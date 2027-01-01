import { formatLeagueDateTime } from '@/lib/timezone'
import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useFocusEffect , useRouter } from '@/lib/navigation'
import {
    acquireJoinableDraft,
    NOMINATION_ORDER_MODE_LABELS,
    ROOKIE_TIMER_EXPIRY_BEHAVIOR_LABELS,
    startDraft,
    type Draft,
    type NominationOrderMode,
    type RookieTimerExpiryBehavior,
} from '@/lib/draft'
import { getActiveRookieDraft, getRookieStartWarning, reseedRookieDraftPicks, startRookieDraft } from '@/lib/rookieDraft'
import { confirmAction, showAlert, showSuccess } from '@/lib/alert'
import { decide, type Decision } from '@/lib/decision'
import { formatDraftDuration, normalizeDraftTimerSeconds, type DraftTimerOption, type RookieRoundOption } from '@/lib/draft-options'
import { useBrowserReadActivity } from '@/hooks/use-browser-read-activity'
import { useFacts } from '@/hooks/use-facts'
import { useScope } from '@/hooks/use-scope'
import { useSending } from '@/hooks/use-sending'
import { sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { useStartsOverOnReturn } from '@/contexts/kept-tab'

const OPEN_DRAFT_STATUSES = new Set(['pending', 'in_progress', 'paused'])
const FINISHED_DRAFT_STATUSES = new Set(['completed', 'cancelled'])

const ACTIVE_DRAFT_CACHE_PREFIX = 'pancake:active-draft:v1:'
type ActiveDraftCacheEntry = { draft: Draft | null }
const readActiveDraftCache = (leagueId: string) =>
    readPersistentCache<ActiveDraftCacheEntry>(`${ACTIVE_DRAFT_CACHE_PREFIX}${leagueId}`) ?? undefined
const writeActiveDraftCache = (leagueId: string, draft: Draft | null) =>
    writePersistentCache<ActiveDraftCacheEntry>(`${ACTIVE_DRAFT_CACHE_PREFIX}${leagueId}`, { draft })

export function useLeagueDraftController(leagueId: string | undefined, options: {
    memberId?: string
    authorized?: boolean
    view?: { draft: Draft | null; loaded: boolean; error: string | null; retry: () => Promise<void> }
} = {}) {
    const timezone = useLeagueTimezone()
    const { push } = useRouter()
    const activity = useBrowserReadActivity()
    const focused = useRef(false)
    const owner = sessionOwner()
    const ownerGeneration = sessionGeneration()
    const resourceKey = JSON.stringify([owner, ownerGeneration, leagueId, options.memberId])
    const activeResource = useRef(resourceKey)
    activeResource.current = resourceKey
    const admission = () => focused.current && options.authorized !== false && owner != null
        && sessionOwner() === owner && sessionGeneration() === ownerGeneration
        && activity.isCurrent(activity.revision) && activeResource.current === resourceKey
    const admissionRef = useRef(admission)
    admissionRef.current = admission
    const activeLeagueIdRef = useRef(leagueId)
    const activeMemberIdRef = useRef(options.memberId)
    activeMemberIdRef.current = options.memberId
    const renderedLeagueIdRef = useRef(resourceKey)
    const mutationGenerationRef = useRef(0)
    const requestSequence = useRef(0)
    const inFlightRequest = useRef<{ leagueId: string; promise: Promise<void>; release: () => void } | null>(null)
    const pendingJoinReads = useRef(new Set<() => void>())
    const refreshQueued = useRef(false)
    activeLeagueIdRef.current = leagueId
    if (renderedLeagueIdRef.current !== resourceKey) {
        renderedLeagueIdRef.current = resourceKey
        mutationGenerationRef.current += 1
    }
    const [draftLoadingOwner, setDraftLoadingOwner] = useState<string | null>(null)
    const draftWrite = useScope(resourceKey)
    const pendingWriteReply = useRef<(() => void) | null>(null)
    const prerequisite = useScope(resourceKey, options.authorized, activity.revision)
    const [checkingDraft, setCheckingDraft] = useState(false)
    useEffect(() => { setCheckingDraft(false) }, [prerequisite])
    useStartsOverOnReturn(draftLoadingOwner !== null || checkingDraft)
    const [nominationMode, setNominationMode] = useState<NominationOrderMode>('user_nominated')
    const [draftTimerSeconds, setDraftTimerSecondsState] = useState<DraftTimerOption>(60)
    const [rookieRounds, setRookieRounds] = useState<RookieRoundOption>(3)
    const [rookieTimerExpiryBehavior, setRookieTimerExpiryBehavior] =
        useState<RookieTimerExpiryBehavior>('auto_pick')
    const initialCached = leagueId ? readActiveDraftCache(resourceKey) : undefined
    const [draftOwnerKey, setDraftOwnerKey] = useState(resourceKey)
    const [activeDraft, setActiveDraft] = useState<Draft | null>(initialCached?.draft ?? null)
    const [activeDraftLoading, setActiveDraftLoading] = useState(true)

    const [activeDraftLoaded, setActiveDraftLoaded] = useState(initialCached !== undefined)
    const [activeDraftError, setActiveDraftError] = useState<string | null>(null)

    const releasePendingReads = useCallback(() => {
        inFlightRequest.current?.release()
        for (const release of pendingJoinReads.current) release()
        pendingJoinReads.current.clear()
    }, [])

    useEffect(() => {
        requestSequence.current += 1
        releasePendingReads()
        inFlightRequest.current = null
        refreshQueued.current = false
        pendingWriteReply.current = null
        setDraftOwnerKey(resourceKey)
        const cached = leagueId ? readActiveDraftCache(resourceKey) : undefined
        setActiveDraft(cached?.draft ?? null)
        setActiveDraftError(null)
        setActiveDraftLoading(Boolean(leagueId))
        setActiveDraftLoaded(cached !== undefined)
        setDraftLoadingOwner(null)
    }, [leagueId, resourceKey, releasePendingReads])

    const ownsAction = useCallback((capturedLeagueId: string, generation: number) => (
        admissionRef.current() && activeLeagueIdRef.current === capturedLeagueId && mutationGenerationRef.current === generation
    ), [])

    const fetchActiveDraft = useCallback((lid: string): Promise<void> => {
        if (activeLeagueIdRef.current !== lid) return Promise.resolve()
        if (!admissionRef.current()) { refreshQueued.current = true; return Promise.resolve() }
        const permits = admissionRef.current
        const key = activeResource.current
        const existing = inFlightRequest.current
        if (existing?.leagueId === lid) {
            refreshQueued.current = true
            return existing.promise
        }
        refreshQueued.current = false
        const requestId = ++requestSequence.current
        const canRead = () => activeLeagueIdRef.current === lid && requestSequence.current === requestId
            && activeResource.current === key && permits() && admissionRef.current()
        const read = acquireJoinableDraft(lid, { memberId: activeMemberIdRef.current, includeCompletedRookie: true, canRead })
        const request = { leagueId: lid, promise: Promise.resolve(), release: read.release }
        setActiveDraftLoading(true)
        request.promise = read.promise
            .then((nextDraft) => {
                if (!canRead()) return
                writeActiveDraftCache(key, nextDraft)
                setActiveDraft(nextDraft)
                setActiveDraftError(null)
            })
            .catch((error: unknown) => {
                if (!canRead()) return
                setActiveDraftError(error instanceof Error ? error.message : 'Could not load active draft')
            })
            .finally(() => {
                request.release()
                if (inFlightRequest.current !== request) return
                inFlightRequest.current = null
                if (!canRead()) return
                setActiveDraftLoaded(true)
                if (refreshQueued.current) {
                    refreshQueued.current = false
                    void fetchActiveDraft(lid)
                } else {
                    setActiveDraftLoading(false)
                }
            })
        inFlightRequest.current = request
        return request.promise
    }, [])

    const suspend = useCallback(() => {
        if (inFlightRequest.current || pendingJoinReads.current.size) refreshQueued.current = true
        requestSequence.current += 1
        if (pendingJoinReads.current.size) setDraftLoadingOwner(null)
        releasePendingReads()
        inFlightRequest.current = null
        setActiveDraftLoading(false)
    }, [releasePendingReads])

    // A tab refresh replaces the snapshot without losing focus. Running cleanup would cancel a pending Join.
    const loadDraftOnFocus = !options.view
    useFocusEffect(useCallback(() => {
        focused.current = true
        if (loadDraftOnFocus && leagueId && activeResource.current === resourceKey) void fetchActiveDraft(leagueId)
        return () => { focused.current = false; suspend() }
    }, [fetchActiveDraft, leagueId, resourceKey, suspend, loadDraftOnFocus]))

    useEffect(() => {
        if (!admissionRef.current()) suspend()
        else {
            const resume = pendingWriteReply.current
            pendingWriteReply.current = null
            resume?.()
            if (leagueId && refreshQueued.current) void fetchActiveDraft(leagueId)
        }
    }, [activity.revision, options.authorized, leagueId, fetchActiveDraft, suspend])

    // Mock Start also holds this callback while League can switch sections and back.
    const visit = mutationGenerationRef.current
    const openDraftRoom = useCallback((draftId: string, draftType: string) => {
        if (!leagueId || mutationGenerationRef.current !== visit) return
        // A Join still looking for its room would open it on top of this one.
        if (pendingJoinReads.current.size) {
            for (const release of pendingJoinReads.current) release()
            setDraftLoadingOwner(null)
        }
        push({
            pathname: draftType === 'snake' ? '/(modals)/rookie-draft-room' : '/(modals)/draft-room',
            params: { draftId },
        })
    }, [leagueId, push, visit])

    const facts = useFacts({ member: options.memberId, league: leagueId })
    const retryActiveDraft = options.view?.retry ?? (() => leagueId && fetchActiveDraft(leagueId))
    const { target: changing, free, run: send } = useSending(leagueId ? `draft:league:${leagueId}` : null, retryActiveDraft)
    async function submitDraftAction<T>(decision: Decision, submit: () => Promise<T>, onSaved: (result: T) => void) {
        if (!leagueId || !decision.stands()) return
        const write = draftWrite.latest()
        setDraftLoadingOwner(leagueId)
        // A submitted write survives an interruption. Keep actions locked until this visit
        // can show its outcome, without sending the write a second time.
        try {
            const saved = await submit()
            if (!write.live()) return
            const finish = () => write.commit(() => {
                setDraftLoadingOwner(null)
                onSaved(saved)
            })
            if (admissionRef.current()) finish()
            else pendingWriteReply.current = finish
        } catch (error) {
            write.commit(() => setDraftLoadingOwner(null))
            decision.fail(error)
        }
    }

    const handleStartDraft = async () => {
        if (!leagueId || !admissionRef.current()) return
        const decision = decide('start draft', facts.ticket())
        if (!free(decision, 'draft')) return
        confirmAction(
            'Start Auction Draft?',
            `This will begin the auction draft for all teams with a ${draftTimerSeconds}-second timer and ${NOMINATION_ORDER_MODE_LABELS[nominationMode].toLowerCase()} nomination order. This cannot be undone.`,
            () => send(decision, 'draft', write => submitDraftAction(
                decision,
                () => write(() => startDraft(leagueId, nominationMode, { isMock: false, timerSeconds: draftTimerSeconds })),
                draft => {
                    setActiveDraft(draft)
                    openDraftRoom(draft.id, draft.draftType)
                },
            )),
            'Start Auction',
        )
    }

    const handleJoinDraftRoom = async () => {
        if (!leagueId || !admissionRef.current() || pendingJoinReads.current.size) return
        const capturedLeagueId = leagueId
        const generation = mutationGenerationRef.current
        const permits = admissionRef.current
        let released = false
        const canRead = () => !released && permits() && ownsAction(capturedLeagueId, generation)
        const read = acquireJoinableDraft(capturedLeagueId, { memberId: options.memberId, includeCompletedRookie: true, canRead })
        const release = () => {
            released = true
            read.release()
            pendingJoinReads.current.delete(release)
        }
        pendingJoinReads.current.add(release)
        setDraftLoadingOwner(capturedLeagueId)
        try {
            const draft = await read.promise
            if (!canRead()) return
            if (!draft || (!OPEN_DRAFT_STATUSES.has(draft.status) && !FINISHED_DRAFT_STATUSES.has(draft.status))) {
                setActiveDraft(null)
                showAlert('No active draft found')
                return
            }
            pendingJoinReads.current.delete(release)
            openDraftRoom(draft.id, draft.draftType)
        } catch (error) {
            if (canRead()) {
                showAlert('Error', error instanceof Error ? error.message : undefined)
            }
        } finally {
            if (canRead()) setDraftLoadingOwner(null)
            release()
        }
    }

    const handleStartRookieDraft = async () => {
        if (!leagueId || !admissionRef.current()) return
        const selectedOptions = { isMock: false, timerSeconds: draftTimerSeconds, rounds: rookieRounds, timerExpiryBehavior: rookieTimerExpiryBehavior }
        const check = prerequisite.latest(admissionRef.current)
        setCheckingDraft(true)
        try {
            const warning = await getRookieStartWarning(leagueId, selectedOptions)
            if (!check.live()) return
            const warningText = warning.code === 'opening_night_unpublished'
                ? 'Opening night is not published yet. Its completion cutoff is unknown.'
                : warning.code === 'opening_night_overrun'
                    ? `This draft could run past opening night. Unfinished picks will be auto-picked at ${formatLeagueDateTime(warning.openingNightCutoff!, timezone)}.`
                    : 'Unfinished picks will be auto-picked at 09:00 Eastern on opening day.'
            const decision = decide('start rookie draft', facts.ticket())
            if (!free(decision, 'draft')) return
            confirmAction(
                'Start Rookie Draft?',
                `${rookieRounds} rounds · ${formatDraftDuration(draftTimerSeconds)} per pick · ${ROOKIE_TIMER_EXPIRY_BEHAVIOR_LABELS[rookieTimerExpiryBehavior]}. ${warningText}`,
                () => send(decision, 'draft', write => submitDraftAction(
                    decision,
                    () => write(() => startRookieDraft(leagueId, selectedOptions)),
                    ({ draft }) => {
                        setDraftTimerSecondsState(60)
                        setRookieRounds(3)
                        setRookieTimerExpiryBehavior('auto_pick')
                        openDraftRoom(draft.id, draft.draftType)
                    },
                )),
                'Start Rookie',
            )
        } catch (error) {
            if (check.live()) showAlert('Could not check opening night', error instanceof Error ? error.message : undefined)
        } finally {
            check.commit(() => setCheckingDraft(false))
        }
    }

    const handleReseedRookiePicks = async () => {
        if (!leagueId || !admissionRef.current()) return
        const check = prerequisite.latest(admissionRef.current)
        const decision = decide('update the pick slots', facts.ticket())
        await send(decision, 'draft', async write => {
            setCheckingDraft(true)
            try {
                const draft = await getActiveRookieDraft(leagueId)
                if (!decision.stands()) return
                if (!draft) {
                    showAlert('No active rookie draft found')
                    return
                }
                return submitDraftAction(
                    decision,
                    () => write(() => reseedRookieDraftPicks(draft.id)),
                    () => showSuccess('Done', 'Pick slots updated to reflect traded picks.'),
                )
            } catch (error) {
                decision.fail(error)
            } finally {
                check.commit(() => setCheckingDraft(false))
            }
        })
    }

    const ownsState = draftOwnerKey === resourceKey
    return {
        activeDraft: options.view ? options.view.draft : ownsState ? activeDraft : null,
        activeDraftError: options.view ? options.view.error : ownsState ? activeDraftError : null,
        activeDraftLoading: ownsState ? activeDraftLoading : Boolean(leagueId),
        activeDraftLoaded: options.view ? options.view.loaded : ownsState && activeDraftLoaded,
        draftLoading: draftLoadingOwner === leagueId || checkingDraft,
        draftChanging: changing !== null,
        draftTimerSeconds,
        fetchActiveDraft,
        handleJoinDraftRoom,
        handleReseedRookiePicks,
        handleStartDraft,
        handleStartRookieDraft,
        nominationMode,
        openDraftRoom,
        retryActiveDraft,
        rookieRounds,
        rookieTimerExpiryBehavior,
        setDraftTimerSeconds: (value: DraftTimerOption) => setDraftTimerSecondsState(normalizeDraftTimerSeconds(value)),
        setNominationMode,
        setRookieRounds,
        setRookieTimerExpiryBehavior,
    }
}
