import { readScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { subscribeLeagueVersion } from '@/lib/league-version'
import { leagueChangesConnected } from '@/lib/league-changes'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { sessionOwner } from '@/lib/session-cache-registry'
import { isOnline, onLifecycle } from '@/lib/lifecycle'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useDraftActivity } from '@/components/league/draft-room/useDraftActivity'
import { activateRookieDraftLeague, commissionerSnakePick, makeRookieSelection, makeSnakePick, processExpiredSnakePick, subscribeToRookieDraft, unsubscribeFromRookieDraft, type RookieDestination, type RookieDraftState, type RookieProspect } from '@/lib/rookieDraft'
import { requestId } from '@/lib/api-client'
import { useFacts } from '@/hooks/use-facts'
import { useScope } from '@/hooks/use-scope'
import { useSending } from '@/hooks/use-sending'
import { isSending } from '@/lib/sending'
import { decide, ROSTER_CHANGED, ROSTER_UNREAD, type FactTicket } from '@/lib/decision'
import { dropPlayer, getRoster, type RosterPlayer } from '@/lib/roster'
import { getErrorMessage, wasRefused } from '@/lib/shared/errors'
import { reportRealtimeCleanup } from '@/lib/realtime'
import { partitionRoster, planRookiePlacement } from '@/lib/roster-capacity'
import { serverClockKnown, serverClockOffset, subscribeServerClock } from '@/lib/server-clock'

import { completeProspects, filterProspects, useRookieShortlist } from '@/components/league/draft-room/useRookieShortlist'
import type { RookieTab } from '@/components/league/draft-room/RookieTargets'

const DRAFT_CHANGED = 'The draft or its roster size changed. Check it and try again.'

type RosterOverflow = {
    newPlayerId: string
    newPlayerName: string
    newRosterPlayerId: string | null
    taxiSlotsAvailable: boolean
    held: FactTicket
}
type TrimOverflow = {
    excess: number
    dropList: RosterPlayer[]
    rosterSize: number
    /** The draft and roster size this list was made for. */
    held: FactTicket
}
export type RookieSelection = {
    player: RookieProspect
    expectedOverallPick: number
    deadline: string | null
    invalid?: string
    uncertain?: boolean
    recheckRoster?: boolean
    destination: RookieDestination
    dropIds: string[]
    roster: RosterPlayer[] | null
    rosterError: string | null
    error: string | null
    requestId: string
}
export type RookieSelectionOutcome = {
    playerName: string
    overallPick: number
    destination: RookieDestination
    droppedNames: string[]
    boardOnly?: boolean
}

function invalidPick(room: RookieDraftState | null, memberId: string | undefined, selection: RookieSelection) {
    const next = room?.nextPick
    // A reset can give the same slot back to the same manager, but it arms a new deadline.
    if (!room || !next || room.draft.isMock || !room.draft.isCurrentSeason || room.draft.status !== 'in_progress'
        || next.memberId !== memberId || next.overallPick !== selection.expectedOverallPick
        || next.timerExpiresAt !== selection.deadline || next.player || next.skippedAt) return 'The turn changed.'
    if (next.timerExpiresAt && !(remainingMs(Date.parse(next.timerExpiresAt)) > 0)) return 'The pick clock expired.'
    const player = room.prospects?.find(p => p.id === selection.player.id)
    if (!player || room.picks.some(p => p.player?.id === player.id) || player.taxi_eligible !== selection.player.taxi_eligible) {
        return 'Rookie availability changed.'
    }
    return null
}

// Give the manager on the clock priority, including when consecutive deadlines are both at zero.
const UNSURE_EXPIRY_DELAY_MS = 1_500
// About three minutes of backed-off reports. The server's own minute job settles a clock that no room did.
const MAX_EXPIRY_ATTEMPTS = 8
const pendingBoards = new Map<string, Promise<RookieDraftState>>()

function restoredBoard(key: string) {
    const room = readPersistentCache<{ state: RookieDraftState | null }>(key)?.state
    if (isOnline() && (room?.nextPick || room?.picks.length)) return null
    return room ?? null
}

function remainingMs(deadline: number) {
    return deadline - (Date.now() + serverClockOffset())
}

export function useRookieDraftRoomController({
    draftId,
    memberId,
    leagueId,
    rosterSize,
    taxiSlots,
}: {
    draftId?: string
    memberId?: string
    leagueId?: string
    rosterSize: number | null
    taxiSlots?: number | null
}) {
    const memberIdRef = useRef(memberId)
    memberIdRef.current = memberId
    const rosterSizeRef = useRef(rosterSize)
    rosterSizeRef.current = rosterSize
    const taxiSlotsRef = useRef(taxiSlots)
    taxiSlotsRef.current = taxiSlots
    // Loading the league again is not a change to its limits.
    const knownLimitsRef = useRef<{ rosterSize: number; taxiSlots: number } | null>(null)
    if (rosterSize != null) knownLimitsRef.current = { rosterSize, taxiSlots: taxiSlots ?? 0 }
    const deferredTrimRef = useRef<(() => void) | null>(null)
    useEffect(() => {
        const resume = deferredTrimRef.current
        if (rosterSize == null || !resume) return
        deferredTrimRef.current = null
        resume()
    }, [rosterSize])

    const cacheKey = `pancake:rookie-room:v1:${sessionOwner()}:${memberId}:${leagueId}:${draftId}`
    const [state, setState] = useState(() => restoredBoard(cacheKey))
    const [loading, setLoading] = useState(!state)
    const [loadError, setLoadError] = useState<{ ownerKey: string; message: string } | null>(null)
    const [prospectsError, setProspectsError] = useState<string | null>(null)
    const [query, setQuery] = useState('')
    const { target: pickSending, run: sendPick } = useSending(draftId && memberId ? `draft:${draftId}:${memberId}` : null, () => reloadRoom.run())
    const [draftToTaxi, setDraftToTaxi] = useState(false)
    const [activeTab, setActiveTab] = useState<RookieTab>('prospects')
    const [pickError, setPickError] = useState<string | null>(null)
    const [completionError, setCompletionError] = useState<string | null>(null)
    const [rosterOverflow, setRosterOverflow] = useState<RosterOverflow | null>(null)
    const [rosterForDrop, setRosterForDrop] = useState<RosterPlayer[]>([])
    const [resolvingOverflow, setResolvingOverflow] = useState(false)
    const [trimOverflow, setTrimOverflow] = useState<TrimOverflow | null>(null)
    const { target: dropping, run: sendDrop } = useSending(memberId ? `roster:${memberId}` : null, () => recheckCompletion())
    const [trimmingId, setTrimmingId] = useState<string | null>(null)
    const [trimAwaitingLimits, setTrimAwaitingLimits] = useState(false)
    const [completionRun, setCompletionRun] = useState(0)
    const [selection, setSelection] = useState<RookieSelection | null>(null)
    // One pick for each turn. A pick that waits in the queue does not hold the next turn.
    const turn = `pick:${selection?.expectedOverallPick ?? state?.nextPick?.overallPick}`
    const picking = isSending(pickSending, turn)
    const [selectionOutcome, setSelectionOutcome] = useState<RookieSelectionOutcome | null>(null)
    const submittingRef = useRef<string | null>(null)
    const selectionRef = useRef(selection)
    selectionRef.current = selection

    const completionErrorRef = useRef(completionError)
    completionErrorRef.current = completionError
    const draftEndCheckedRef = useRef(false)
    const completionEpochRef = useRef(0)
    const completionPhaseRef = useRef<string | null>(null)
    const expiryAttemptRef = useRef<{
        key: string; attempts: number; nextAt: number; inFlight: boolean; completed: boolean; epoch: number; limit: number
    } | null>(null)
    const zeroClockRef = useRef<{ seconds: number | null; clockEnd: number | null }>({ seconds: null, clockEnd: null })
    const roomSnapshotRef = useRef(state)
    const channelRef = useRef<ReturnType<typeof subscribeToRookieDraft> | null>(null)
    const activity = useDraftActivity(draftId && memberId && leagueId ? `${draftId}:${memberId}:${leagueId}` : null)
    const { epoch, capture, canRead: canRefresh, isCurrent: activityIsCurrent, canAct, markReady, blockActions } = activity
    const readOwnerKey = activity.identity
    const stateOwnerRef = useRef(readOwnerKey)
    const renderedReadOwnerRef = useRef(readOwnerKey)
    const activeReadOwnerRef = useRef<string | null>(readOwnerKey)
    activeReadOwnerRef.current = readOwnerKey
    const loadSeqRef = useRef(0)
    const activeDraftIdRef = useRef(draftId)
    const seasonIdentity = stateOwnerRef.current === readOwnerKey && state
        ? `${state.draft.leagueSeasonId}:${state.draft.isCurrentSeason}` : ''
    const ownerIdentity = `${readOwnerKey}:${activity.visit}:${seasonIdentity}`
    const renderedActivityEpochRef = useRef(epoch)
    const renderedOwnerRef = useRef(ownerIdentity)
    const activeOwnerRef = useRef(ownerIdentity)
    const mutationGenerationRef = useRef(0)
    const [actionStateOwner, setActionStateOwner] = useState(ownerIdentity)
    activeDraftIdRef.current = draftId
    activeOwnerRef.current = ownerIdentity
    const selectionScope = useScope(ownerIdentity)

    if (renderedOwnerRef.current !== ownerIdentity) {
        renderedOwnerRef.current = ownerIdentity
        mutationGenerationRef.current += 1
        draftEndCheckedRef.current = false
        expiryAttemptRef.current = null
    }
    if (renderedActivityEpochRef.current !== epoch) {
        renderedActivityEpochRef.current = epoch
        mutationGenerationRef.current += 1
    }
    const ownsActionState = actionStateOwner === ownerIdentity
    // Joining the live room pauses new commands without ending this visit, so a started action still finishes.
    const mutationIsCurrent = useCallback((generation: number, identity: string) =>
        canRefresh() && mutationGenerationRef.current === generation && activeOwnerRef.current === identity, [canRefresh])

    if (renderedReadOwnerRef.current !== readOwnerKey) {
        renderedReadOwnerRef.current = readOwnerKey
        loadSeqRef.current += 1
        draftEndCheckedRef.current = false
        expiryAttemptRef.current = null
    }
    useEffect(() => { setDraftToTaxi(false) }, [draftId, memberId])
    const ownsDraft = stateOwnerRef.current === readOwnerKey
    const visibleState = ownsDraft ? state : null
    const draftLeagueMatches = Boolean(leagueId && visibleState?.draft.leagueId === leagueId)
    const draftSeasonIsCurrent = Boolean(visibleState?.draft.leagueSeasonId && visibleState.draft.isCurrentSeason)
    const draftFact = `draft:${draftId}` as const
    const facts = useFacts({
        member: memberId, league: leagueId, limits: rosterSize,
        [draftFact]: visibleState && [visibleState.draft.status === 'completed', visibleState.draft.completedAt, draftSeasonIsCurrent],
    })
    const activeOverflow = useCallback((roster: RosterPlayer[]): TrimOverflow | null => {
        const currentRosterSize = rosterSizeRef.current
        if (currentRosterSize == null) return null
        const active = partitionRoster(roster).active
        return { excess: active.length - currentRosterSize, dropList: active, rosterSize: currentRosterSize, held: facts.ticket('limits', draftFact) }
    }, [facts, draftFact])

    useEffect(() => {
        loadSeqRef.current += 1
        stateOwnerRef.current = readOwnerKey
        draftEndCheckedRef.current = false
        expiryAttemptRef.current = null
        const cached = restoredBoard(cacheKey)
        roomSnapshotRef.current = cached
        setState(cached)
        setLoading(Boolean(draftId) && !cached)
        setLoadError(null)
        setProspectsError(null)
        setQuery('')
        setActiveTab('prospects')
        setPickError(null)
        setCompletionError(null)
        setRosterOverflow(null)
        setRosterForDrop([])
        setResolvingOverflow(false)
        setTrimOverflow(null)
        setTrimmingId(null)
        setTrimAwaitingLimits(false)
        setSelection(null)
        setSelectionOutcome(null)
    }, [draftId, readOwnerKey, cacheKey])

    useEffect(() => {
        mutationGenerationRef.current += 1
        submittingRef.current = null
        setActionStateOwner(ownerIdentity)
        setPickError(null)
        setCompletionError(null)
        setRosterOverflow(null)
        setRosterForDrop([])
        setResolvingOverflow(false)
        setTrimOverflow(null)
        setTrimmingId(null)
        setTrimAwaitingLimits(false)
        setSelection(null)
        setSelectionOutcome(null)
    }, [ownerIdentity])

    const readScope = useScope(readOwnerKey)
    const load = useCallback(async () => {
        if (!canRefresh() || !draftId || !leagueId || !memberId) return false
        const readEpoch = capture()
        const seq = ++loadSeqRef.current
        const ticket = readScope.ticket(() => activityIsCurrent(readEpoch) && seq === loadSeqRef.current && activeReadOwnerRef.current === readOwnerKey)
        try {
            // Even a forced read would inherit an unfinished pre-join response from the previous visit.
            const preceding = pendingBoards.get(readOwnerKey)
            if (preceding) {
                await preceding.catch(() => undefined)
                if (!ticket.live()) return false
            }
            const request = readScreenView<RookieDraftState>(screenScope('draft-room', leagueId, memberId, { draftId }), { force: true })
            pendingBoards.set(readOwnerKey, request)
            const payload = await request.finally(() => {
                if (pendingBoards.get(readOwnerKey) === request) pendingBoards.delete(readOwnerKey)
            })
            if (!ticket.live()) return false
            const data = payload?.draft ? payload : null
            if (data && (data.draft.id !== draftId || data.draft.leagueId !== leagueId || !Array.isArray(data.picks))) {
                throw new Error('Draft changed. Check the board again.')
            }
            if (data && !completeProspects(data.prospects, data.classStatus?.availableCount)) {
                ticket.commit(() => {
                    setProspectsError('Prospects read unavailable')
                    if (!roomSnapshotRef.current) setState({ ...data, prospects: [] })
                })
                return false
            }
            return ticket.commit(() => {
                const prior = roomSnapshotRef.current
                if (prior && data && prior.picks.some((pick, index) => pick.player && pick.player.id !== data.picks[index]?.player?.id)) {
                    setSelectionOutcome(null)
                }
                writePersistentCache(cacheKey, { state: data })
                roomSnapshotRef.current = data
                setState(data)
                setLoadError(null)
                setProspectsError(null)
            }) && data != null
        } catch (e) {
            ticket.commit(() => setLoadError({ ownerKey: readOwnerKey, message: getErrorMessage(e) ?? 'Failed to refresh draft' }))
            return false
        } finally {
            ticket.commit(() => setLoading(false))
        }
    }, [draftId, readOwnerKey, readScope, capture, canRefresh, activityIsCurrent, cacheKey, leagueId, memberId])

    const reloadRoom = useMemo(() => {
        let disposed = false
        let pending = false
        let inFlight: Promise<boolean> | null = null
        let inFlightEpoch = -1
        let timer: ReturnType<typeof setTimeout> | null = null
        const isCurrent = () => !disposed && activeReadOwnerRef.current === readOwnerKey
        const invalidate = () => { loadSeqRef.current += 1 }
        const run = (catchUp = false): Promise<boolean> => {
            if (!isCurrent() || !draftId) return Promise.resolve(false)
            if (catchUp && inFlight && inFlightEpoch === capture()) {
                return inFlight
            }
            pending = true
            blockActions()
            if (!canRefresh()) return Promise.resolve(false)
            if (inFlight) {
                invalidate()
                return inFlight
            }
            if (timer) clearTimeout(timer)
            timer = null
            const task = (async () => {
                let loaded = false
                try {
                    do {
                        pending = false
                        const readEpoch = capture()
                        inFlightEpoch = readEpoch
                        loaded = await load() && activityIsCurrent(readEpoch) && !pending
                        if (loaded) markReady(readEpoch)
                    } while (pending && isCurrent() && canRefresh())
                    return loaded && isCurrent()
                } finally {
                    inFlight = null
                }
            })()
            inFlight = task
            return task
        }
        const trigger = () => {
            if (!isCurrent() || !draftId) return
            blockActions()
            pending = true
            if (inFlight) { invalidate(); return }
            if (!canRefresh() || timer) return

            timer = setTimeout(() => { timer = null; if (canRefresh()) void run() }, 250)
        }
        return {
            run, trigger,
            versionChanged: trigger,
            suspend: () => {
                pending = true
                invalidate()
                if (timer) clearTimeout(timer)
                timer = null
            },
            activate: () => { disposed = false; activeReadOwnerRef.current = readOwnerKey },
            cancel: () => {
                inFlightEpoch = -1
                disposed = true
                pending = false
                if (timer) clearTimeout(timer)
                timer = null
                invalidate()
                if (activeReadOwnerRef.current === readOwnerKey) activeReadOwnerRef.current = null
            },
        }
    }, [canRefresh, draftId, load, blockActions, readOwnerKey, capture, activityIsCurrent, markReady])

    useEffect(() => {
        reloadRoom.activate()
        if (!draftId || !memberId || !leagueId) return reloadRoom.cancel
        let active = true

        const requestedDraftId = draftId
        const isCurrent = () => active && activeDraftIdRef.current === requestedDraftId
            && activeReadOwnerRef.current === readOwnerKey
        const channel = subscribeToRookieDraft(requestedDraftId, () => {
            if (!isCurrent()) return
            reloadRoom.trigger()
        }, async () => {
            if (!isCurrent()) return false
            return reloadRoom.run()
        })
        channelRef.current = channel
        const topics = ['draft', 'catchup', 'season', 'roster', 'inventory', 'settings', 'member']
        const stopVersion = subscribeLeagueVersion(leagueId, snapshot => {
            if (snapshot.changes.some(change => topics.includes(change.topic)
                || Array.isArray(change.scope?.topics) && change.scope.topics.some(topic => topics.includes(topic)))) reloadRoom.versionChanged()
        })
        return () => {
            active = false
            reloadRoom.cancel()
            if (channelRef.current === channel) {
                reportRealtimeCleanup('rookie draft', unsubscribeFromRookieDraft(channel))
                channelRef.current = null
            }
            stopVersion?.()
        }
    }, [draftId, memberId, readOwnerKey, reloadRoom, blockActions, leagueId])

    useEffect(() => {
        if (canRefresh() && !canAct()) {
            // Let the first private join supply the board and pool together on an already connected socket.
            if (!roomSnapshotRef.current && leagueId && serverClockKnown() && leagueChangesConnected(leagueId)) {
                const seq = loadSeqRef.current
                const timer = setTimeout(() => {
                    if (seq === loadSeqRef.current && activityIsCurrent(epoch)) void reloadRoom.run(true)
                }, 100)
                return () => clearTimeout(timer)
            }
            void reloadRoom.run(true)
        } else if (!canRefresh()) {
            if (!completionErrorRef.current) {
                draftEndCheckedRef.current = false
                setTrimOverflow(null)
            }
            reloadRoom.suspend()
        }
    }, [epoch, canRefresh, canAct, reloadRoom, leagueId, activityIsCurrent])

    const clockEnd = useMemo(() => {
        if (visibleState?.draft.status !== 'in_progress') return null
        if (!visibleState.nextPick?.timerExpiresAt) return null
        return new Date(visibleState.nextPick.timerExpiresAt).getTime()
    }, [visibleState?.draft.status, visibleState?.nextPick?.timerExpiresAt])

    const firstReportAt = useRef(0)
    // A second measured from room entry can leave the last choice enabled almost a second too long.
    // Even a clock correction that leaves the displayed second unchanged moves the next tick.
    const subscribeCountdown = useCallback((notify: () => void) => {
        if (!clockEnd || !activityIsCurrent(epoch)) return () => {}
        let timer: ReturnType<typeof setTimeout> | undefined
        const tick = () => {
            clearTimeout(timer)
            if (!activityIsCurrent(epoch)) return
            const ms = remainingMs(clockEnd)
            if (ms > 0) timer = setTimeout(tick, ms % 1000 || 1000)
            notify()
        }
        const align = () => {
            // Keep settlement on its whole-second cadence. The estimated clock can lead the database;
            // advancing the report with the display would cost a no-op, a board read and a two-second retry.
            const ms = remainingMs(clockEnd)
            firstReportAt.current = ms > 0 ? Date.now() + Math.ceil(ms / 1000) * 1000 : 0
            tick()
        }
        align()
        const stopClock = subscribeServerClock(align)
        const stopFocus = onLifecycle(['focus'], tick)
        return () => {
            clearTimeout(timer)
            stopClock()
            stopFocus()
        }
    }, [clockEnd, activityIsCurrent, epoch])
    const secondsLeft = useSyncExternalStore(
        subscribeCountdown,
        () => clockEnd ? Math.max(0, Math.ceil(remainingMs(clockEnd) / 1000)) : null,
        () => null,
    )

    useEffect(() => {
        // A report that was only waiting has sent nothing, so a countdown that moved off zero drops it.
        if (secondsLeft !== 0 && expiryAttemptRef.current?.attempts === 0) expiryAttemptRef.current = null
        if (secondsLeft !== 0 || !draftId || !visibleState?.nextPick || picking
            || visibleState.draft.status !== 'in_progress' || !draftSeasonIsCurrent) return
        const stableMemberId = memberIdRef.current ?? memberId
        if (!stableMemberId) return
        // Every open room reports a clock at zero, whatever the rule, so the draft moves on without the manager on
        // the clock. That manager reports on the first whole-second tick; the others give it priority.
        const onClock = visibleState.nextPick.memberId === stableMemberId
        // A zero that spans two deadlines is not proof the new turn just ran out.
        const leftOver = zeroClockRef.current.clockEnd !== clockEnd
        const showsErrors = onClock && visibleState.draft.timerExpiryBehavior === 'auto_pick'
        const key = `${draftId}:${visibleState.nextPick.overallPick}:${visibleState.nextPick.timerExpiresAt ?? ''}`
        if (expiryAttemptRef.current?.key !== key) {
            const delay = onClock && !leftOver ? Math.max(0, firstReportAt.current - Date.now()) : UNSURE_EXPIRY_DELAY_MS
            expiryAttemptRef.current = {
                key, attempts: 0, nextAt: performance.now() + delay, inFlight: false, completed: false,
                epoch, limit: MAX_EXPIRY_ATTEMPTS,
            }
        }
        const attempt = expiryAttemptRef.current
        // Coming back or reconnecting earns a fresh set of reports.
        if (attempt.epoch !== epoch) {
            attempt.epoch = epoch
            attempt.limit = attempt.attempts + MAX_EXPIRY_ATTEMPTS
        }
        let active = true
        let retry: ReturnType<typeof setTimeout> | undefined
        const generation = mutationGenerationRef.current
        const identity = ownerIdentity
        const isCurrent = () => active && mutationIsCurrent(generation, identity)
            && expiryAttemptRef.current === attempt
        const run = async () => {
            if (!isCurrent() || attempt.completed) return
            if (!attempt.inFlight && canAct()
                && attempt.attempts < attempt.limit && performance.now() >= attempt.nextAt) {
                attempt.inFlight = true
                attempt.attempts += 1
                attempt.nextAt = performance.now() + [2000, 5000, 10000, 30000][Math.min(attempt.attempts - 1, 3)]
                try {
                    const result = await processExpiredSnakePick(draftId, stableMemberId)
                    if (isCurrent()) {
                        attempt.completed = result?.processed === true
                        if (showsErrors) setPickError(null)
                        await reloadRoom.run()
                    }
                } catch (e) {
                    if (isCurrent() && showsErrors) setPickError(getErrorMessage(e) ?? 'Auto-pick failed')
                } finally {
                    attempt.inFlight = false
                }
            }
            // A room that cannot act schedules nothing; becoming able to act runs this effect again.
            if (isCurrent() && !attempt.completed && canAct() && attempt.attempts < attempt.limit) {
                const wait = attempt.nextAt - performance.now()
                retry = setTimeout(() => { void run() }, attempt.attempts === 0 && wait > 0 ? Math.ceil(wait) : Math.max(500, wait))
            }
        }
        void run()
        return () => { active = false; if (retry) clearTimeout(retry) }
    }, [canAct, draftId, draftSeasonIsCurrent, reloadRoom, memberId, ownerIdentity, picking, secondsLeft,
        visibleState?.draft.status, visibleState?.draft.timerExpiryBehavior, visibleState?.nextPick, mutationIsCurrent, epoch, activity.ready,
        clockEnd])
    if (zeroClockRef.current.seconds !== secondsLeft) zeroClockRef.current = { seconds: secondsLeft, clockEnd }

    const draftCompleted = visibleState?.draft.status === 'completed'
    const completionPhase = draftCompleted && draftSeasonIsCurrent ? `${ownerIdentity}:${visibleState.draft.completedAt ?? ''}` : null
    if (completionPhaseRef.current !== completionPhase) {
        completionPhaseRef.current = completionPhase
        completionEpochRef.current += 1
    }
    useEffect(() => {
        if (draftCompleted && draftSeasonIsCurrent) return
        draftEndCheckedRef.current = false
        setTrimOverflow(null)
        setTrimmingId(null)
        setTrimAwaitingLimits(false)
        setCompletionError(null)
    }, [draftCompleted, draftSeasonIsCurrent])
    const recheckCompletion = useCallback(() => {
        draftEndCheckedRef.current = false
        setTrimOverflow(null)
        setTrimAwaitingLimits(rosterSizeRef.current == null)
        setCompletionRun(run => run + 1)
    }, [])
    useEffect(() => {
        if (trimOverflow && trimOverflow.rosterSize !== rosterSize) recheckCompletion()
    }, [trimOverflow, rosterSize, recheckCompletion])
    useEffect(() => {
        const stableMemberId = memberIdRef.current ?? memberId
        if (!canAct() || completionError || !draftCompleted || !draftSeasonIsCurrent || !draftLeagueMatches || visibleState?.draft.isMock || picking || !stableMemberId || !leagueId || rosterSize == null || draftEndCheckedRef.current) return

        draftEndCheckedRef.current = true
        setTrimAwaitingLimits(false)
        setCompletionError(null)
        setRosterOverflow(null)
        setRosterForDrop([])
        ;(async () => {
            const generation = mutationGenerationRef.current
            const identity = ownerIdentity
            const completionEpoch = completionEpochRef.current
            try {
                const roster = await getRoster(stableMemberId, leagueId, visibleState?.draft.leagueSeasonId)
                if (!(mutationIsCurrent(generation, identity) && completionEpochRef.current === completionEpoch)) return
                const overflow = activeOverflow(roster)
                if (!overflow) {
                    draftEndCheckedRef.current = false
                    return
                }
                if (overflow.excess > 0) {
                    setTrimOverflow(overflow)
                } else if (draftId) {
                    setTrimOverflow(null)
                    await activateRookieDraftLeague(draftId)
                    if (mutationIsCurrent(generation, identity) && completionEpochRef.current === completionEpoch) await reloadRoom.run()
                }
            } catch (e) {
                if (mutationIsCurrent(generation, identity) && completionEpochRef.current === completionEpoch) {
                    draftEndCheckedRef.current = false
                    setCompletionError(getErrorMessage(e) ?? 'Could not finish the roster check.')
                }
            }
        })()
    }, [draftCompleted, draftSeasonIsCurrent, draftLeagueMatches, visibleState, picking, draftId, leagueId, rosterSize, memberId, reloadRoom, ownerIdentity, canAct, activity.ready, mutationIsCurrent, completionError, activeOverflow, completionRun])

    async function handleTrimDrop(rosterPlayerId: string) {
        const chosen = trimOverflow?.dropList.find(row => row.id === rosterPlayerId)
        if (!trimOverflow || !chosen) return
        const decision = decide(`drop ${chosen.players?.display_name ?? 'this player'}`)
        if (!decision.stands() || !visibleState) return
        const prompted = trimOverflow
        if (!prompted.held.same()) { decision.stop(DRAFT_CHANGED); return }
        const generation = mutationGenerationRef.current
        const identity = ownerIdentity
        const completionEpoch = completionEpochRef.current
        const samePhase = () => activeOwnerRef.current === identity && completionEpochRef.current === completionEpoch
        const isCurrent = () => mutationIsCurrent(generation, identity) && completionEpochRef.current === completionEpoch
        const leagueSeasonId = visibleState.draft.leagueSeasonId
        const stillRequired = async () => {
            const stableMemberId = memberIdRef.current ?? memberId
            if (!stableMemberId || !leagueId) return false
            const { active } = partitionRoster(await getRoster(stableMemberId, leagueId, leagueSeasonId))
            return active.length - prompted.rosterSize === prompted.excess
                && active.some(row => row.id === chosen.id && row.players?.id === chosen.players?.id
                    && row.players?.display_name === chosen.players?.display_name)
        }
        const continueTrim = async () => {
            const stableMemberId = memberIdRef.current ?? memberId
            if (!stableMemberId || !leagueId) return
            const roster = await getRoster(stableMemberId, leagueId, leagueSeasonId)
            if (!isCurrent()) return
            const overflow = activeOverflow(roster)
            if (!overflow) { deferredTrimRef.current = resumeTrim; setTrimAwaitingLimits(true); return }
            setTrimAwaitingLimits(false)
            setRosterOverflow(null)
            setRosterForDrop([])
            setTrimOverflow(overflow.excess <= 0 ? null : overflow)
            if (overflow.excess <= 0 && draftId && isCurrent()) await reloadRoom.run()
        }
        const resumeTrim = () => {
            if (!isCurrent()) return
            continueTrim().catch(() => {
                if (isCurrent()) setCompletionError('Player dropped. Refresh the roster before making another change.')
            })
        }
        setTrimmingId(rosterPlayerId)
        await sendDrop(decision, chosen.id, async write => {
            setTrimOverflow(null)
            let dropped = false
            try {
                try {
                    const required = await stillRequired()
                    // A room that is rejoining may have missed a reset, so its board is read before the drop is sent.
                    if (canRefresh() && !canAct()) await reloadRoom.run(true)
                    if (!decision.stands()) return
                    if (!required || !prompted.held.same()) {
                        decision.stop(required ? DRAFT_CHANGED : ROSTER_CHANGED)
                        if (samePhase()) recheckCompletion()
                        return
                    }
                } catch {
                    if (isCurrent()) setCompletionError('No player was dropped.')
                    else decision.stop(ROSTER_UNREAD)
                    return
                }
                await write(() => dropPlayer(rosterPlayerId, leagueSeasonId, draftId))
                if (!isCurrent()) {
                    if (samePhase()) recheckCompletion()
                    return
                }
                dropped = true
                setTrimOverflow(null)
                await continueTrim()
            } catch (error) {
                if (!isCurrent()) {
                    if (!dropped) decision.fail(error)
                    if (samePhase()) recheckCompletion()
                } else {
                    if (dropped) {
                        setCompletionError('Player dropped. Refresh the roster before making another change.')
                    } else {
                        setCompletionError('Could not confirm the drop. Refresh the roster before making another change.')
                    }
                }
            }
        }, { place: true })
        if (samePhase()) setTrimmingId(null)
    }

    async function handlePick(player: RookieProspect) {
        const stableMemberId = memberIdRef.current
        if (!canAct() || !activity.isCurrentVisit() || !draftId || !stableMemberId || picking
            || visibleState?.draft.status !== 'in_progress' || roomSnapshotRef.current !== visibleState
            || (clockEnd != null && !(remainingMs(clockEnd) > 0))) return
        const generation = mutationGenerationRef.current
        const identity = ownerIdentity
        const decision = decide(`draft ${player.display_name}`)

        setPickError(null)
        await sendPick(decision, `${turn}+${player.id}`, async write => {
            try {
                const result = await write(() => makeSnakePick(draftId, stableMemberId, player.id, draftToTaxi))
                if (!mutationIsCurrent(generation, identity)) return
                setQuery('')
                await reloadRoom.run()
                if (!mutationIsCurrent(generation, identity)) return

                if (result?.rosterOverflow) {
                    let newRosterPlayerId: string | null = null
                    let dropList: RosterPlayer[] = []
                    if (leagueId) {
                        try {
                            const roster = await getRoster(stableMemberId, leagueId, visibleState?.draft.leagueSeasonId)
                            if (!mutationIsCurrent(generation, identity)) return
                            const match = roster.find((rosterPlayer) => rosterPlayer.players?.id === player.id)
                            newRosterPlayerId = match?.id ?? null
                            dropList = partitionRoster(roster).active.filter(
                                (rosterPlayer) => rosterPlayer.players?.id !== player.id,
                            )
                        } catch {
                            if (mutationIsCurrent(generation, identity)) {
                                setPickError('Player drafted, but roster details could not load. Open Roster to resolve any overflow.')
                            }
                            return
                        }
                    }
                    if (!mutationIsCurrent(generation, identity)) return
                    setRosterForDrop(dropList)
                    setRosterOverflow({
                        newPlayerId: player.id,
                        newPlayerName: player.display_name,
                        newRosterPlayerId,
                        taxiSlotsAvailable: result.taxiSlotsAvailable,
                        held: facts.ticket('limits', draftFact),
                    })
                }
            } catch (e) {
                if (mutationIsCurrent(generation, identity)) {
                    setPickError(getErrorMessage(e) ?? 'Pick failed')
                    await reloadRoom.run()
                } else decision.fail(e)
            }
        })
    }

    function validChoice(current: RookieSelection) {
        return canAct() && activity.isCurrentVisit() && !current.recheckRoster && !submittingRef.current && selectionRef.current === current
            && !current.invalid && !invalidPick(roomSnapshotRef.current, memberId, current)
    }

    async function beginSelection(player: RookieProspect) {
        const stableMemberId = memberIdRef.current
        const next = visibleState?.nextPick
        if (!canAct() || !activity.isCurrentVisit() || !draftId || !stableMemberId || !leagueId || picking
            || !visibleState || !next || roomSnapshotRef.current !== visibleState || submittingRef.current || selectionRef.current) return
        const review: RookieSelection = {
            player, expectedOverallPick: next.overallPick, deadline: next.timerExpiresAt, destination: 'active', dropIds: [],
            roster: null, rosterError: null, error: null, requestId: requestId(),
        }
        if (invalidPick(visibleState, stableMemberId, review)) return
        const ticket = selectionScope.latest(activity.canQueue)
        setPickError(null)
        setSelectionOutcome(null)
        selectionRef.current = review
        setSelection(review)
        try {
            const roster = await getRoster(stableMemberId, leagueId, visibleState.draft.leagueSeasonId)
            ticket.commit(() => setSelection(current => current ? { ...current, roster } : current))
        } catch (e) {
            const message = getErrorMessage(e) ?? 'Could not load your roster.'
            ticket.commit(() => setSelection(current => current ? { ...current, rosterError: message } : current))
        }
    }

    function chooseSelectionDestination(destination: RookieDestination) {
        if (!selection || !validChoice(selection) || selection.destination === destination) return
        if (destination === 'taxi' && (!selection.player.taxi_eligible || !taxiSlotsRef.current)) return
        setSelection({ ...selection, destination, dropIds: [], error: null, uncertain: false, requestId: requestId() })
    }

    function toggleSelectionDrop(rosterPlayerId: string) {
        if (!selection || !validChoice(selection) || !selection.roster || selection.destination === 'drop') return
        if (!partitionRoster(selection.roster)[selection.destination].some(row => row.id === rosterPlayerId)) return
        setSelection({
            ...selection,
            dropIds: selection.dropIds.includes(rosterPlayerId)
                ? selection.dropIds.filter(id => id !== rosterPlayerId)
                : [...selection.dropIds, rosterPlayerId],
            error: null, uncertain: false, requestId: requestId(),
        })
    }

    function cancelSelection() {
        if (submittingRef.current || selectionRef.current !== selection) return
        selectionScope.supersede()
        selectionRef.current = null
        setSelection(null)
    }

    async function confirmSelection() {
        const current = selection
        const stableMemberId = memberIdRef.current
        if (!current?.roster || !draftId || !stableMemberId || !validChoice(current) || rosterSizeRef.current == null || !validPlacement(current)) return
        const roster = current.roster
        const ticket = selectionScope.ticket(activity.canQueue)
        const decision = decide(`draft ${current.player.display_name}`)
        const tapped = capture()
        await sendPick(decision, `pick:${current.expectedOverallPick}+${current.player.id}`, async write => {
            submittingRef.current = current.requestId
            setSelection({ ...current, error: null })
            try {
                const result = await write(() => makeRookieSelection(draftId, {
                    memberId: stableMemberId,
                    playerId: current.player.id,
                    destination: current.destination,
                    dropRosterPlayerIds: current.dropIds,
                    expectedOverallPick: current.expectedOverallPick,
                    requestId: current.requestId,
                    beforeSend: async () => {
                        // Once they have left, this board is old. The server still checks the turn, the clock and the drops.
                        const here = ticket.live() && activityIsCurrent(tapped)
                        if (!decision.stands() || (here && (invalidPick(roomSnapshotRef.current, stableMemberId, current) || !validPlacement(current)))) {
                            throw new Error('Check this pick again before confirming.')
                        }
                    },
                }), { requestId: current.requestId })
                const names = new Map(roster.map(row => [row.id, row.players?.display_name ?? 'Player']))
                const committed = ticket.commit(() => {
                    selectionScope.supersede()
                    setSelection(null)
                    setSelectionOutcome({
                        playerName: current.player.display_name,
                        overallPick: result.pick.overall_pick,
                        destination: current.destination,
                        droppedNames: current.dropIds.map(id => names.get(id) ?? 'Player'),
                    })
                    setQuery('')
                })
                if (committed) await reloadRoom.run()
            } catch (e) {
                const uncertain = !wasRefused(e)
                const message = uncertain ? 'No confirmation received. Check the board before retrying.' : getErrorMessage(e)
                const committed = ticket.commit(() => setSelection(latest => latest ? {
                    ...latest, error: message, uncertain, recheckRoster: true, requestId: uncertain ? current.requestId : requestId(),
                } : latest))
                if (committed) await reloadRoom.run()
                else decision.fail(e)
            } finally {
                if (submittingRef.current === current.requestId) submittingRef.current = null
            }
        })
    }

    function validPlacement(current: RookieSelection) {
        if (!current.roster || !knownLimitsRef.current) return false
        const limits = { ...knownLimitsRef.current, irSlots: 0 }
        if (current.destination === 'taxi' && (!current.player.taxi_eligible || !limits.taxiSlots)) return false
        const plan = planRookiePlacement(current.roster, limits, current.destination, current.dropIds)
        const choices = plan.dropChoices ? partitionRoster(current.roster)[plan.dropChoices] : []
        return plan.valid && current.dropIds.every(id => choices.some(row => row.id === id))
    }

    // Disable an open confirmation before the first paint of zero or a replaced turn.
    useLayoutEffect(() => {
        if (!selection || !ownsActionState || picking || !activity.ready) return
        const made = visibleState?.picks.find(pick => pick.overallPick === selection.expectedOverallPick)
        if (selection.uncertain && made?.player?.id === selection.player.id && made.memberId === memberId) {
            setSelection(null)
            setSelectionOutcome({
                playerName: selection.player.display_name,
                overallPick: selection.expectedOverallPick,
                destination: selection.destination,
                // The board proves the pick and owner, not the placement or drops in the missing reply.
                droppedNames: [], boardOnly: true,
            })
        } else if (!selection.invalid) {
            const invalid = invalidPick(visibleState, memberId, selection)
            if (invalid) setSelection({ ...selection, invalid, recheckRoster: false })
        }
    }, [selection, visibleState, memberId, picking, ownsActionState, activity.ready, secondsLeft])

    // A refusal can arrive while offline. Wait for a current board before admitting changes to the retry.
    const recheck = selection?.recheckRoster && !picking && activity.ready && ownsActionState ? selection.requestId : null
    const seasonId = visibleState?.draft.leagueSeasonId
    useEffect(() => {
        if (!recheck || !memberId || !leagueId || !seasonId) return
        const ticket = selectionScope.latest(activity.canQueue)
        void getRoster(memberId, leagueId, seasonId).catch(() => null).then(fresh => {
            ticket.commit(() => setSelection(latest => latest?.requestId === recheck ? {
                ...latest, roster: fresh, rosterError: fresh ? null : 'Check your roster again.', recheckRoster: false,
                dropIds: latest.dropIds.filter(id => fresh?.some(row => row.id === id)),
            } : latest))
        })
    }, [recheck, memberId, leagueId, seasonId, selectionScope, activity.canQueue])

    async function handleCommissionerPick(player: RookieProspect) {
        const targetMemberId = visibleState?.nextPick?.memberId
        if (!canAct() || !activity.isCurrentVisit() || !draftId || !targetMemberId || picking
            || roomSnapshotRef.current !== visibleState || visibleState?.draft.status !== 'paused'
            || visibleState.draft.pauseReason !== 'timer_expired_commissioner_pick') return
        const generation = mutationGenerationRef.current
        const identity = ownerIdentity
        const decision = decide(`draft ${player.display_name}`)

        setPickError(null)
        await sendPick(decision, `${turn}+${player.id}`, async write => {
            try {
                await write(() => commissionerSnakePick(draftId, targetMemberId, player.id, draftToTaxi))
                if (!mutationIsCurrent(generation, identity)) return
                setQuery('')
                await reloadRoom.run()
            } catch (e) {
                if (mutationIsCurrent(generation, identity)) {
                    setPickError(getErrorMessage(e) ?? 'Commissioner pick failed')
                    await reloadRoom.run()
                } else decision.fail(e)
            }
        })
    }

    async function resolveByDrop(rosterPlayerId: string) {
        const decision = decide(`drop ${rosterForDrop.find(row => row.id === rosterPlayerId)?.players?.display_name ?? 'this player'}`)
        if (!decision.stands()) return
        if (!rosterOverflow || !draftSeasonIsCurrent || !visibleState || visibleState.draft.isMock || !draftLeagueMatches) { decision.stop(ROSTER_CHANGED); return }
        if (!rosterOverflow.held.same()) { decision.stop(DRAFT_CHANGED); return }
        const generation = mutationGenerationRef.current
        const identity = ownerIdentity
        const { leagueSeasonId } = visibleState.draft
        setResolvingOverflow(true)
        await sendDrop(decision, rosterPlayerId, async write => {
            setRosterOverflow(null)
            setRosterForDrop([])
            try {
                await write(() => dropPlayer(rosterPlayerId, leagueSeasonId, draftId))
                if (!mutationIsCurrent(generation, identity)) return
                setRosterOverflow(null)
                if (draftId) await reloadRoom.run()
            } catch (error) {
                if (mutationIsCurrent(generation, identity)) {
                    setPickError('Could not finish the roster check. Open Roster to confirm the drop and resolve any overflow.')
                } else decision.fail(error)
            }
        }, { place: true })
        if (activeOwnerRef.current === identity) setResolvingOverflow(false)
    }

    const refresh = useCallback(async () => {
        setCompletionError(null)
        draftEndCheckedRef.current = false
        await reloadRoom.run()
    }, [reloadRoom])

    const available = useMemo(() => {
        const picked = new Set(visibleState?.picks.flatMap(pick => pick.player ? [pick.player.id] : []) ?? [])
        return visibleState?.prospects?.filter(player => !picked.has(player.id)) ?? []
    }, [visibleState])
    const accountId = sessionOwner()
    const draft = visibleState?.draft
    const shortlist = useRookieShortlist(accountId && memberId && leagueId && draft && draftLeagueMatches && draftSeasonIsCurrent
        && draft.isMock === false && draft.draftType === 'snake' && ['in_progress', 'paused', 'pending'].includes(draft.status)
        ? { accountId, memberId, leagueId, seasonId: draft.leagueSeasonId, draftId: draft.id } : null,
    available, activity.ready && !picking, canAct)

    return {
        state: visibleState,
        actionsReady: activity.ready,
        canAct,
        isCurrentVisit: activity.isCurrentVisit,
        loading: ownsDraft ? loading : true,
        loadError: loadError?.ownerKey === readOwnerKey ? loadError.message : null,
        prospectsLoadError: ownsDraft ? prospectsError : null,
        shortlist,
        query,
        setQuery,
        draftToTaxi,
        setDraftToTaxi,
        prospects: ownsDraft ? filterProspects(available, query) : [],
        prospectsLoading: !activity.ready,
        picking: ownsDraft && ownsActionState ? picking : false,
        activeTab: !shortlist && activeTab === 'shortlist' ? 'board' : activeTab,
        setActiveTab,
        secondsLeft,
        pickError: ownsDraft && ownsActionState ? pickError : null,
        completionError: ownsDraft && ownsActionState && draftCompleted && draftSeasonIsCurrent ? completionError : null,
        rosterOverflow: ownsDraft && ownsActionState && draftLeagueMatches && draftSeasonIsCurrent && !draftCompleted ? rosterOverflow : null,
        rosterForDrop: ownsDraft && ownsActionState ? rosterForDrop : [],
        resolvingOverflow: ownsDraft && ownsActionState ? resolvingOverflow || rosterForDrop.some(row => isSending(dropping, row.id)) : false,
        trimOverflow: ownsDraft && ownsActionState && draftLeagueMatches && draftSeasonIsCurrent && draftCompleted ? trimOverflow : null,
        trimmingId: ownsDraft && ownsActionState ? trimmingId ?? trimOverflow?.dropList.find(row => isSending(dropping, row.id))?.id ?? null : null,
        trimAwaitingLimits: ownsDraft && ownsActionState && draftLeagueMatches && draftSeasonIsCurrent && draftCompleted
            && rosterSize == null && trimAwaitingLimits && !completionError,
        memberId: memberId ?? memberIdRef.current,
        refresh,
        handleTrimDrop,
        handlePick,
        handleCommissionerPick,
        resolveByDrop,
        selection: ownsDraft && ownsActionState ? selection : null,
        selectionOutcome: ownsDraft && ownsActionState ? selectionOutcome : null,
        beginSelection,
        chooseSelectionDestination,
        toggleSelectionDrop,
        cancelSelection,
        confirmSelection,
    }
}
