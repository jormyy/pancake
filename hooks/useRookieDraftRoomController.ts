import { readScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { subscribeLeagueVersion } from '@/lib/league-version'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { sessionOwner } from '@/lib/session-cache-registry'
import { onLifecycle } from '@/lib/lifecycle'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useDraftActivity } from '@/components/league/draft-room/useDraftActivity'
import { activateRookieDraftLeague, commissionerSnakePick, makeRookieSelection, makeSnakePick, processExpiredSnakePick, subscribeToRookieDraft, unsubscribeFromRookieDraft, type RookieDestination, type RookieDraftState, type RookieProspect } from '@/lib/rookieDraft'
import { requestId } from '@/lib/api-client'
import { useScope } from '@/hooks/use-scope'
import { dropPlayer, getRoster, type RosterPlayer } from '@/lib/roster'
import { getErrorMessage } from '@/lib/shared/errors'
import { reportRealtimeCleanup } from '@/lib/realtime'
import { partitionRoster } from '@/lib/roster-capacity'
import { serverClockKnown, serverClockOffset, subscribeServerClock } from '@/lib/server-clock'

type ActiveTab = 'prospects' | 'board'
type RosterOverflow = {
    newPlayerId: string
    newPlayerName: string
    newRosterPlayerId: string | null
    taxiSlotsAvailable: boolean
}
type TrimOverflow = {
    excess: number
    dropList: RosterPlayer[]
    rosterSize: number
}
export type RookieSelection = {
    player: RookieProspect
    expectedOverallPick: number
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
}

// A room waits this long before reporting a zero it cannot vouch for: another manager's clock, whose own room
// normally reports first, or a zero left over from the pick before, which the countdown replaces on its next render.
const UNSURE_EXPIRY_DELAY_MS = 1_500

export function useRookieDraftRoomController({
    draftId,
    memberId,
    leagueId,
    rosterSize,
}: {
    draftId?: string
    memberId?: string
    leagueId?: string
    rosterSize: number | null
}) {
    const memberIdRef = useRef(memberId)
    memberIdRef.current = memberId
    const rosterSizeRef = useRef(rosterSize)
    rosterSizeRef.current = rosterSize
    const deferredTrimRef = useRef<(() => void) | null>(null)
    const activeOverflow = useCallback((roster: RosterPlayer[]) => {
        const currentRosterSize = rosterSizeRef.current
        if (currentRosterSize == null) return null
        const active = partitionRoster(roster).active
        return { excess: active.length - currentRosterSize, dropList: active, rosterSize: currentRosterSize }
    }, [])
    useEffect(() => {
        const resume = deferredTrimRef.current
        if (rosterSize == null || !resume) return
        deferredTrimRef.current = null
        resume()
    }, [rosterSize])

    const cacheKey = `pancake:rookie-room:v1:${sessionOwner()}:${memberId}:${leagueId}:${draftId}`
    const [initialCache] = useState(() => readPersistentCache<{ state: RookieDraftState | null }>(cacheKey))
    const [initialProspects] = useState(() => readPersistentCache<RookieProspect[]>(`${cacheKey}:prospects`))
    const [state, setState] = useState<RookieDraftState | null>(initialCache?.state ?? null)
    const [loading, setLoading] = useState(!initialCache)
    const [loadError, setLoadError] = useState<{ ownerKey: string; message: string } | null>(null)
    const [prospectsError, setProspectsError] = useState<{ ownerKey: string; query: string; message: string } | null>(null)
    const [query, setQuery] = useState('')
    const [prospects, setProspects] = useState<RookieProspect[]>(initialProspects ?? [])
    const [prospectsLoading, setProspectsLoading] = useState(false)
    const [picking, setPicking] = useState(false)
    const [draftToTaxi, setDraftToTaxi] = useState(false)
    const [activeTab, setActiveTab] = useState<ActiveTab>('prospects')
    const [secondsLeft, setSecondsLeft] = useState<number | null>(null)
    const [pickError, setPickError] = useState<string | null>(null)
    const [completionError, setCompletionError] = useState<string | null>(null)
    const [rosterOverflow, setRosterOverflow] = useState<RosterOverflow | null>(null)
    const [rosterForDrop, setRosterForDrop] = useState<RosterPlayer[]>([])
    const [resolvingOverflow, setResolvingOverflow] = useState(false)
    const [trimOverflow, setTrimOverflow] = useState<TrimOverflow | null>(null)
    const [trimmingId, setTrimmingId] = useState<string | null>(null)
    const [trimAwaitingLimits, setTrimAwaitingLimits] = useState(false)
    const [completionRun, setCompletionRun] = useState(0)
    const [selection, setSelection] = useState<RookieSelection | null>(null)
    const [selectionOutcome, setSelectionOutcome] = useState<RookieSelectionOutcome | null>(null)
    const submittingRef = useRef(false)

    const completionErrorRef = useRef(completionError)
    completionErrorRef.current = completionError
    const draftEndCheckedRef = useRef(false)
    const completionEpochRef = useRef(0)
    const completionPhaseRef = useRef<string | null>(null)
    const expiryAttemptRef = useRef<{
        key: string; attempts: number; nextAt: number; inFlight: boolean; completed: boolean
    } | null>(null)
    const zeroClockRef = useRef<{ seconds: number | null; clockEnd: number | null }>({ seconds: null, clockEnd: null })
    const roomSnapshotRef = useRef<RookieDraftState | null>(initialCache?.state ?? null)
    const prospectsDirtyRef = useRef(true)
    const channelRef = useRef<ReturnType<typeof subscribeToRookieDraft> | null>(null)
    const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const queryRef = useRef('')
    const lastSearchQueryRef = useRef('')
    const activity = useDraftActivity(draftId && memberId && leagueId ? `${draftId}:${memberId}:${leagueId}` : null)
    const { epoch, capture, canRead: canRefresh, isCurrent: activityIsCurrent, canAct, markReady, blockActions } = activity
    const readOwnerKey = activity.identity
    const stateOwnerRef = useRef(readOwnerKey)
    const renderedReadOwnerRef = useRef(readOwnerKey)
    const activeReadOwnerRef = useRef<string | null>(readOwnerKey)
    activeReadOwnerRef.current = readOwnerKey
    const loadSeqRef = useRef(0)
    const prospectsSeqRef = useRef(0)
    const activeDraftIdRef = useRef(draftId)
    const pollRevisionRef = useRef<string | null>(null)
    const seasonIdentity = stateOwnerRef.current === readOwnerKey && state
        ? `${state.draft.leagueSeasonId}:${state.draft.isCurrentSeason}` : ''
    const ownerIdentity = `${readOwnerKey}:${seasonIdentity}`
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
    const mutationIsCurrent = useCallback((generation: number, identity: string) =>
        canAct() && mutationGenerationRef.current === generation && activeOwnerRef.current === identity, [canAct])

    if (renderedReadOwnerRef.current !== readOwnerKey) {
        renderedReadOwnerRef.current = readOwnerKey
        loadSeqRef.current += 1
        prospectsSeqRef.current += 1
        pollRevisionRef.current = null
        draftEndCheckedRef.current = false
        expiryAttemptRef.current = null
    }
    useEffect(() => { setDraftToTaxi(false) }, [draftId, memberId])
    const ownsDraft = stateOwnerRef.current === readOwnerKey
    const visibleState = ownsDraft ? state : null
    const draftLeagueMatches = Boolean(leagueId && visibleState?.draft.leagueId === leagueId)
    const draftSeasonIsCurrent = Boolean(visibleState?.draft.leagueSeasonId && visibleState.draft.isCurrentSeason)

    useEffect(() => {
        loadSeqRef.current += 1
        prospectsSeqRef.current += 1
        stateOwnerRef.current = readOwnerKey
        pollRevisionRef.current = null
        draftEndCheckedRef.current = false
        expiryAttemptRef.current = null
        queryRef.current = ''
        lastSearchQueryRef.current = ''
        const cached = readPersistentCache<{ state: RookieDraftState | null }>(cacheKey)
        const prospects = readPersistentCache<RookieProspect[]>(`${cacheKey}:prospects`)
        roomSnapshotRef.current = cached?.state ?? null
        prospectsDirtyRef.current = true
        setState(cached?.state ?? null)
        setLoading(Boolean(draftId) && !cached)
        setLoadError(null)
        setProspectsError(null)
        setQuery('')
        setProspects(prospects ?? [])
        setProspectsLoading(Boolean(draftId) && !prospects)
        setPicking(false)
        setActiveTab('prospects')
        setSecondsLeft(null)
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
        setActionStateOwner(ownerIdentity)
        setPicking(false)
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

    const load = useCallback(async (deferInitialPaint = false) => {
        if (!canRefresh() || activeReadOwnerRef.current !== readOwnerKey) return false
        const readEpoch = capture()
        const requestedDraftId = draftId
        if (!requestedDraftId) {
            setLoading(false)
            return false
        }
        const seq = ++loadSeqRef.current
        try {
            // A saved room carries no server time, so until a response has set the server clock the room is read
            // from the server rather than its saved copy.
            const payload = leagueId && memberId ? await readScreenView<RookieDraftState>(screenScope('draft-room', leagueId, memberId, { draftId: requestedDraftId }), serverClockKnown() ? { checkVersion: true } : { force: true }) : null
            const data = payload?.draft ? payload : null
            if (!activityIsCurrent(readEpoch) || seq !== loadSeqRef.current || activeDraftIdRef.current !== requestedDraftId || activeReadOwnerRef.current !== readOwnerKey) return false
            const previous = roomSnapshotRef.current
            const picked = new Set(data?.picks.flatMap(pick => pick.player ? [pick.player.id] : []) ?? [])
            if (previous?.draft.leagueSeasonId !== data?.draft.leagueSeasonId
                || previous?.picks.some(pick => pick.player && !picked.has(pick.player.id))) {
                prospectsDirtyRef.current = true
            }
            writePersistentCache(cacheKey, { state: data })
            roomSnapshotRef.current = data
            if (!deferInitialPaint) setState(data)
            setLoadError(null)
            return true
        } catch (e) {
            if (!activityIsCurrent(readEpoch) || seq !== loadSeqRef.current || activeDraftIdRef.current !== requestedDraftId || activeReadOwnerRef.current !== readOwnerKey) return false
            console.error(e)
            setLoadError({ ownerKey: readOwnerKey, message: getErrorMessage(e) ?? 'Failed to refresh draft' })
            return false
        } finally {
            if (!deferInitialPaint && activityIsCurrent(readEpoch) && seq === loadSeqRef.current && activeDraftIdRef.current === requestedDraftId && activeReadOwnerRef.current === readOwnerKey) setLoading(false)
        }
    }, [draftId, readOwnerKey, capture, canRefresh, activityIsCurrent, cacheKey, leagueId, memberId])

    const loadProspects = useCallback(async (q?: string) => {
        if (!canRefresh() || activeReadOwnerRef.current !== readOwnerKey) return false
        const readEpoch = capture()
        const requestId = ++prospectsSeqRef.current
        const requestedDraftId = draftId
        const requestedQuery = q?.trim() ?? ''
        if (!requestedDraftId) {
            setProspects([])
            setProspectsLoading(false)
            return false
        }
        setProspectsLoading(true)
        try {
            const room = leagueId && memberId ? await readScreenView<{ prospects?: RookieProspect[] }>(screenScope('draft-room', leagueId, memberId, { draftId: requestedDraftId, ...(requestedQuery ? { query: requestedQuery } : {}) }), { checkVersion: false }) : null
            const data = room?.prospects ?? []
            if (!activityIsCurrent(readEpoch) || prospectsSeqRef.current !== requestId || activeDraftIdRef.current !== requestedDraftId || activeReadOwnerRef.current !== readOwnerKey) return false
            prospectsDirtyRef.current = false
            lastSearchQueryRef.current = requestedQuery
            if (!requestedQuery) writePersistentCache(`${cacheKey}:prospects`, data)
            setProspects(previous => {
                if (!requestedQuery) return data
                const known = new Set(previous.map(player => player.id))
                const additions = data.filter(player => !known.has(player.id))
                return additions.length ? [...previous, ...additions] : previous
            })
            setProspectsError(null)
            return true
        } catch (e) {
            if (!activityIsCurrent(readEpoch) || prospectsSeqRef.current !== requestId || activeDraftIdRef.current !== requestedDraftId || activeReadOwnerRef.current !== readOwnerKey) return false
            prospectsDirtyRef.current = true
            console.error(e)
            setProspectsError({ ownerKey: readOwnerKey, query: requestedQuery,
                message: getErrorMessage(e) ?? 'Failed to load prospects' })
            return false
        } finally {
            if (activityIsCurrent(readEpoch) && prospectsSeqRef.current === requestId && activeDraftIdRef.current === requestedDraftId && activeReadOwnerRef.current === readOwnerKey) setProspectsLoading(false)
        }
    }, [draftId, readOwnerKey, capture, canRefresh, activityIsCurrent, cacheKey, leagueId, memberId])

    const reloadRoom = useMemo(() => {
        let disposed = false
        let pending = false
        let poolPending = false
        let inFlight: Promise<boolean> | null = null
        let inFlightEpoch = -1
        let timer: ReturnType<typeof setTimeout> | null = null
        const isCurrent = () => !disposed && activeReadOwnerRef.current === readOwnerKey
        const invalidate = () => { loadSeqRef.current += 1; prospectsSeqRef.current += 1 }
        const run = (refreshProspects = false, catchUp = false): Promise<boolean> => {
            if (!isCurrent() || !draftId) return Promise.resolve(false)
            if (catchUp && inFlight && inFlightEpoch === capture()) {
                poolPending ||= refreshProspects
                return inFlight
            }
            pending = true
            poolPending ||= refreshProspects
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
                        const refreshPool = poolPending || prospectsDirtyRef.current
                        poolPending = false
                        const deferInitialPaint = roomSnapshotRef.current === null
                        const stateLoaded = await load(deferInitialPaint)
                        const poolRead = refreshPool && isCurrent() && canRefresh()
                        const poolLoaded = poolRead || prospectsDirtyRef.current && isCurrent() && canRefresh()
                            ? await loadProspects(queryRef.current.trim() || undefined) : true
                        loaded = stateLoaded && poolLoaded && activityIsCurrent(readEpoch)
                        if (deferInitialPaint && activityIsCurrent(readEpoch) && !pending) {
                            setState(roomSnapshotRef.current)
                            setLoading(false)
                        }
                        if (loaded && poolRead) prospectsDirtyRef.current = false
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
    }, [canRefresh, draftId, load, loadProspects, readOwnerKey, capture, activityIsCurrent, markReady])

    useEffect(() => {
        reloadRoom.activate()
        if (!draftId) return reloadRoom.cancel
        let active = true

        const requestedDraftId = draftId
        const isCurrent = () => active && activeDraftIdRef.current === requestedDraftId
            && activeReadOwnerRef.current === readOwnerKey
        const channel = subscribeToRookieDraft(requestedDraftId, () => {
            if (!isCurrent()) return
            pollRevisionRef.current = null
            reloadRoom.trigger()
        }, async () => {
            if (!isCurrent()) return false
            pollRevisionRef.current = null
            blockActions()
            return reloadRoom.run(true, true)
        })
        channelRef.current = channel
        const stopVersion = leagueId ? subscribeLeagueVersion(leagueId, snapshot => { if (snapshot.changes.some(change => change.topic === 'draft' || change.topic === 'catchup' || Array.isArray(change.scope.topics) && change.scope.topics.includes('draft'))) reloadRoom.versionChanged() }) : undefined
        return () => {
            active = false
            reloadRoom.cancel()
            if (channelRef.current === channel) {
                reportRealtimeCleanup('rookie draft', unsubscribeFromRookieDraft(channel))
                channelRef.current = null
            }
            stopVersion?.()
        }
    }, [canRefresh, draftId, readOwnerKey, reloadRoom, capture, activityIsCurrent, blockActions, leagueId])

    useEffect(() => {
        pollRevisionRef.current = null
        if (canRefresh() && !canAct()) void reloadRoom.run(false, true)
        else if (!canRefresh()) {
            if (!completionErrorRef.current) {
                draftEndCheckedRef.current = false
                setTrimOverflow(null)
            }
            reloadRoom.suspend()
        }
    }, [epoch, canRefresh, canAct, reloadRoom])

    useEffect(() => {
        if (!ownsDraft) { queryRef.current = ''; lastSearchQueryRef.current = ''; return }
        queryRef.current = query
        if (!canAct()) {
            if (query.trim() !== lastSearchQueryRef.current) prospectsDirtyRef.current = true
            return
        }
        if (query === lastSearchQueryRef.current) return
        lastSearchQueryRef.current = query
        if (searchTimer.current) clearTimeout(searchTimer.current)
        searchTimer.current = setTimeout(() => {
            if (canAct()) void loadProspects(query.trim() || undefined)
            else prospectsDirtyRef.current = true
        }, 300)
        return () => {
            if (searchTimer.current) clearTimeout(searchTimer.current)
        }
    }, [query, loadProspects, ownsDraft, canAct, activity.ready])

    const clockEnd = useMemo(() => {
        if (visibleState?.draft.status !== 'in_progress') return null
        if (!visibleState.nextPick?.timerExpiresAt) return null
        return new Date(visibleState.nextPick.timerExpiresAt).getTime()
    }, [visibleState?.draft.status, visibleState?.nextPick?.timerExpiresAt])

    // The pick deadline is server time, so the countdown runs on the server's clock as read from its responses.
    const clockOffset = useSyncExternalStore(subscribeServerClock, serverClockOffset, serverClockOffset)
    useEffect(() => {
        if (!clockEnd) {
            setSecondsLeft(null)
            return
        }
        if (!canRefresh()) return
        let id: ReturnType<typeof setInterval> | null = null
        const serverNow = () => Date.now() + clockOffset
        const stop = () => {
            if (id !== null) { clearInterval(id); id = null }
        }
        const tick = () => {
            if (!canRefresh()) return
            const remaining = Math.max(0, Math.ceil((clockEnd - serverNow()) / 1000))
            setSecondsLeft(remaining)
            if (remaining === 0) stop()
        }
        const start = () => {
            tick()
            if (id === null && clockEnd > serverNow()) id = setInterval(tick, 1_000)
        }
        if (typeof document === 'undefined' || document.visibilityState !== 'hidden') start()
        const unsubscribe = onLifecycle(['visible', 'hidden'], event => {
            if (event === 'hidden') stop()
            else start()
        })
        return () => {
            stop()
            unsubscribe()
        }
    }, [clockEnd, clockOffset, canRefresh, epoch])

    useEffect(() => {
        // A report that was only waiting has sent nothing, so a countdown that moved off zero drops it.
        if (secondsLeft !== 0 && expiryAttemptRef.current?.attempts === 0) expiryAttemptRef.current = null
        if (secondsLeft !== 0 || !draftId || !visibleState?.nextPick || picking
            || visibleState.draft.status !== 'in_progress' || !draftSeasonIsCurrent) return
        const stableMemberId = memberIdRef.current ?? memberId
        if (!stableMemberId) return
        // Every open room reports a clock at zero, whatever the rule, so the draft moves on without the manager on
        // the clock. That manager's room reports at once; the others wait long enough to see its result first.
        const onClock = visibleState.nextPick.memberId === stableMemberId
        // When a pick ends, the next pick first renders with the old zero, before its countdown restarts.
        const leftOver = zeroClockRef.current.clockEnd !== clockEnd
        const showsErrors = onClock && visibleState.draft.timerExpiryBehavior === 'auto_pick'
        const key = `${draftId}:${visibleState.nextPick.overallPick}:${visibleState.nextPick.timerExpiresAt ?? ''}`
        if (expiryAttemptRef.current?.key !== key) {
            expiryAttemptRef.current = {
                key, attempts: 0, nextAt: onClock && !leftOver ? 0 : performance.now() + UNSURE_EXPIRY_DELAY_MS, inFlight: false, completed: false,
            }
        }
        const attempt = expiryAttemptRef.current
        let active = true
        let retry: ReturnType<typeof setTimeout> | undefined
        const generation = mutationGenerationRef.current
        const identity = ownerIdentity
        const isCurrent = () => active && mutationIsCurrent(generation, identity)
            && expiryAttemptRef.current === attempt
        const run = async () => {
            if (!isCurrent() || attempt.completed) return
            if (!attempt.inFlight && canAct()
                && performance.now() >= attempt.nextAt) {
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
            if (isCurrent() && !attempt.completed) {
                retry = setTimeout(() => { void run() }, Math.max(500, attempt.nextAt - performance.now()))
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
                    if (mutationIsCurrent(generation, identity) && completionEpochRef.current === completionEpoch) await load()
                }
            } catch (e) {
                if (mutationIsCurrent(generation, identity) && completionEpochRef.current === completionEpoch) {
                    draftEndCheckedRef.current = false
                    setCompletionError(getErrorMessage(e) ?? 'Could not finish the roster check.')
                }
            }
        })()
    }, [draftCompleted, draftSeasonIsCurrent, draftLeagueMatches, visibleState, picking, draftId, leagueId, rosterSize, memberId, load, ownerIdentity, canAct, activity.ready, mutationIsCurrent, completionError, activeOverflow, completionRun])

    async function handleTrimDrop(rosterPlayerId: string) {
        if (!canAct() || !trimOverflow || completionError || trimmingId || !draftCompleted || !draftSeasonIsCurrent || completionPhaseRef.current !== completionPhase || !visibleState || visibleState.draft.isMock || !draftLeagueMatches ||
            !ownsActionState || activeOwnerRef.current !== ownerIdentity) return
        if (trimOverflow.rosterSize !== rosterSizeRef.current) return
        const prompted = trimOverflow
        const generation = mutationGenerationRef.current
        const identity = ownerIdentity
        const completionEpoch = completionEpochRef.current
        setTrimmingId(rosterPlayerId)
        setTrimOverflow(null)
        const isCurrent = () => mutationIsCurrent(generation, identity) && completionEpochRef.current === completionEpoch
        const leagueSeasonId = visibleState.draft.leagueSeasonId
        const stillRequired = async () => {
            const stableMemberId = memberIdRef.current ?? memberId
            if (!stableMemberId || !leagueId) return false
            const overflow = activeOverflow(await getRoster(stableMemberId, leagueId, leagueSeasonId))
            return Boolean(overflow && overflow.rosterSize === prompted.rosterSize && overflow.excess > 0
                && overflow.dropList.some(rosterPlayer => rosterPlayer.id === rosterPlayerId))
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
            if (overflow.excess <= 0 && draftId && isCurrent()) await load()
        }
        const resumeTrim = () => {
            if (!isCurrent()) return
            continueTrim().catch(() => {
                if (isCurrent()) setCompletionError('Player dropped. Refresh the roster before making another change.')
            })
        }
        let dropped = false
        try {
            try {
                const required = await stillRequired()
                if (!isCurrent()) return
                if (!required) { recheckCompletion(); return }
            } catch {
                if (isCurrent()) setCompletionError('No player was dropped.')
                return
            }
            await dropPlayer(rosterPlayerId, leagueSeasonId, draftId)
            if (!isCurrent()) return
            dropped = true
            setTrimOverflow(null)
            await continueTrim()
        } catch {
            if (mutationIsCurrent(generation, identity) && completionEpochRef.current === completionEpoch) {
                if (dropped) {
                    setCompletionError('Player dropped. Refresh the roster before making another change.')
                } else {
                    setCompletionError('Could not confirm the drop. Refresh the roster before making another change.')
                }
            }
        } finally {
            if (activeOwnerRef.current === identity && completionEpochRef.current === completionEpoch) setTrimmingId(null)
        }
    }

    async function handlePick(player: RookieProspect) {
        const stableMemberId = memberIdRef.current
        if (!canAct() || !draftId || !stableMemberId || picking) return
        const generation = mutationGenerationRef.current
        const identity = ownerIdentity

        setPickError(null)
        setPicking(true)
        try {
            const result = await makeSnakePick(draftId, stableMemberId, player.id, draftToTaxi)
            if (!mutationIsCurrent(generation, identity)) return
            queryRef.current = ''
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
                })
            }
        } catch (e) {
            if (mutationIsCurrent(generation, identity)) {
                setPickError(getErrorMessage(e) ?? 'Pick failed')
                await reloadRoom.run()
            }
        } finally {
            if (activeOwnerRef.current === identity) setPicking(false)
        }
    }

    async function beginSelection(player: RookieProspect) {
        const stableMemberId = memberIdRef.current
        const next = visibleState?.nextPick
        if (!canAct() || !draftId || !stableMemberId || !leagueId || picking || !visibleState || visibleState.draft.isMock
            || !next || next.memberId !== stableMemberId) return
        const generation = mutationGenerationRef.current
        const identity = ownerIdentity
        const ticket = selectionScope.latest(() => mutationIsCurrent(generation, identity))
        setPickError(null)
        setSelectionOutcome(null)
        setSelection({
            player, expectedOverallPick: next.overallPick, destination: 'active', dropIds: [],
            roster: null, rosterError: null, error: null, requestId: requestId(),
        })
        try {
            const roster = await getRoster(stableMemberId, leagueId, visibleState.draft.leagueSeasonId)
            ticket.commit(() => setSelection(current => current ? { ...current, roster } : current))
        } catch (e) {
            const message = getErrorMessage(e) ?? 'Could not load your roster.'
            ticket.commit(() => setSelection(current => current ? { ...current, rosterError: message } : current))
        }
    }

    function chooseSelectionDestination(destination: RookieDestination) {
        if (submittingRef.current) return
        setSelection(current => current ? { ...current, destination, dropIds: [], error: null, requestId: requestId() } : current)
    }

    function toggleSelectionDrop(rosterPlayerId: string) {
        if (submittingRef.current) return
        setSelection(current => current ? {
            ...current,
            dropIds: current.dropIds.includes(rosterPlayerId)
                ? current.dropIds.filter(id => id !== rosterPlayerId)
                : [...current.dropIds, rosterPlayerId],
            error: null,
            requestId: requestId(),
        } : current)
    }

    function cancelSelection() {
        if (submittingRef.current) return
        selectionScope.supersede()
        setSelection(null)
    }

    async function confirmSelection() {
        const current = selection
        const stableMemberId = memberIdRef.current
        if (!current || !current.roster || submittingRef.current || !canAct() || !draftId || !stableMemberId) return
        submittingRef.current = true
        const generation = mutationGenerationRef.current
        const identity = ownerIdentity
        const roster = current.roster
        const ticket = selectionScope.ticket(() => mutationIsCurrent(generation, identity))
        const ownerTicket = selectionScope.ticket()
        setPicking(true)
        setSelection({ ...current, error: null })
        try {
            const result = await makeRookieSelection(draftId, {
                memberId: stableMemberId,
                playerId: current.player.id,
                destination: current.destination,
                dropRosterPlayerIds: current.dropIds,
                expectedOverallPick: current.expectedOverallPick,
                requestId: current.requestId,
            })
            const names = new Map(roster.map(row => [row.id, row.players?.display_name ?? 'Player']))
            const committed = ticket.commit(() => {
                selectionScope.supersede()
                setSelection(null)
                setSelectionOutcome({
                    playerName: current.player.display_name,
                    overallPick: result?.pick?.overall_pick ?? current.expectedOverallPick,
                    destination: current.destination,
                    droppedNames: current.dropIds.map(id => names.get(id) ?? 'Player'),
                })
                queryRef.current = ''
                setQuery('')
            })
            if (committed) await reloadRoom.run(true)
        } catch (e) {
            const message = getErrorMessage(e) ?? 'Pick failed'
            const committed = ticket.commit(() => setSelection(latest => latest ? { ...latest, error: message, requestId: requestId() } : latest))
            if (committed) {
                await reloadRoom.run(true)
                const refreshTicket = selectionScope.latest(() => mutationIsCurrent(generation, identity))
                const fresh = leagueId && visibleState
                    ? await getRoster(stableMemberId, leagueId, visibleState.draft.leagueSeasonId).catch(() => null) : null
                if (fresh) {
                    refreshTicket.commit(() => setSelection(latest => latest
                        ? { ...latest, roster: fresh, dropIds: latest.dropIds.filter(id => fresh.some(row => row.id === id)) } : latest))
                }
            }
        } finally {
            submittingRef.current = false
            ownerTicket.commit(() => setPicking(false))
        }
    }

    useEffect(() => {
        if (!selection || submittingRef.current) return
        const made = visibleState?.picks.find(pick => pick.overallPick === selection.expectedOverallPick)
        if (made?.player?.id !== selection.player.id || made.memberId !== memberIdRef.current) return
        setSelection(null)
        setSelectionOutcome({
            playerName: selection.player.display_name,
            overallPick: selection.expectedOverallPick,
            destination: selection.destination,
            droppedNames: selection.dropIds.map(id => selection.roster?.find(row => row.id === id)?.players?.display_name ?? 'Player'),
        })
    }, [selection, visibleState?.picks])

    async function handleCommissionerPick(player: RookieProspect) {
        const targetMemberId = visibleState?.nextPick?.memberId
        if (!canAct() || !draftId || !targetMemberId || picking) return
        const generation = mutationGenerationRef.current
        const identity = ownerIdentity

        setPickError(null)
        setPicking(true)
        try {
            await commissionerSnakePick(draftId, targetMemberId, player.id, draftToTaxi)
            if (!mutationIsCurrent(generation, identity)) return
            queryRef.current = ''
            setQuery('')
            await reloadRoom.run()
        } catch (e) {
            if (mutationIsCurrent(generation, identity)) {
                setPickError(getErrorMessage(e) ?? 'Commissioner pick failed')
                await reloadRoom.run()
            }
        } finally {
            if (activeOwnerRef.current === identity) setPicking(false)
        }
    }

    async function resolveByDrop(rosterPlayerId: string) {
        if (!canAct() || !rosterOverflow || resolvingOverflow || !draftSeasonIsCurrent || !visibleState || visibleState.draft.isMock || !draftLeagueMatches ||
            !ownsActionState || activeOwnerRef.current !== ownerIdentity) return
        const generation = mutationGenerationRef.current
        const identity = ownerIdentity
        setResolvingOverflow(true)
        setRosterOverflow(null)
        setRosterForDrop([])
        try {
            await dropPlayer(rosterPlayerId, visibleState.draft.leagueSeasonId, draftId)
            if (!mutationIsCurrent(generation, identity)) return
            setRosterOverflow(null)
            if (draftId) await load()
        } catch {
            if (mutationIsCurrent(generation, identity)) {
                setPickError('Could not finish the roster check. Open Roster to confirm the drop and resolve any overflow.')
            }
        } finally {
            if (activeOwnerRef.current === identity) setResolvingOverflow(false)
        }
    }

    const refresh = useCallback(async () => {
        setCompletionError(null)
        draftEndCheckedRef.current = false
        await reloadRoom.run(true)
    }, [reloadRoom])

    const matchedProspects = useMemo(() => {
        const needle = query.trim().toLowerCase()
        if (!needle) return prospects
        return prospects.filter(player => (player.display_name ?? '').toLowerCase().includes(needle)
            || (player.nba_team ?? '').toLowerCase().includes(needle)
            || (player.position ?? '').toLowerCase().includes(needle))
    }, [prospects, query])

    const availableProspects = useMemo(() => {
        const picked = new Set(visibleState?.picks.flatMap(pick => pick.player ? [pick.player.id] : []) ?? [])
        return matchedProspects.filter(player => !picked.has(player.id))
    }, [matchedProspects, visibleState?.picks])

    return {
        state: visibleState,
        actionsReady: activity.ready,
        canAct,
        loading: ownsDraft ? loading : true,
        loadError: loadError?.ownerKey === readOwnerKey ? loadError.message : null,
        prospectsLoadError: prospectsError?.ownerKey === readOwnerKey && prospectsError.query === query.trim()
            ? prospectsError.message : null,
        query,
        setQuery,
        draftToTaxi,
        setDraftToTaxi,
        prospects: ownsDraft ? availableProspects : [],
        prospectsLoading: ownsDraft ? prospectsLoading : true,
        picking: ownsDraft && ownsActionState ? picking : false,
        activeTab,
        setActiveTab,
        secondsLeft,
        pickError: ownsDraft && ownsActionState ? pickError : null,
        completionError: ownsDraft && ownsActionState && draftCompleted && draftSeasonIsCurrent ? completionError : null,
        rosterOverflow: ownsDraft && ownsActionState && draftLeagueMatches && draftSeasonIsCurrent && !draftCompleted ? rosterOverflow : null,
        rosterForDrop: ownsDraft && ownsActionState ? rosterForDrop : [],
        resolvingOverflow: ownsDraft && ownsActionState ? resolvingOverflow : false,
        trimOverflow: ownsDraft && ownsActionState && draftLeagueMatches && draftSeasonIsCurrent && draftCompleted ? trimOverflow : null,
        trimmingId: ownsDraft && ownsActionState ? trimmingId : null,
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
