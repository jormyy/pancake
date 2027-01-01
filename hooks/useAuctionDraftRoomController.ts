import { useLeagueContext } from '@/contexts/league-context'
import { readScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { subscribeLeagueVersion } from '@/lib/league-version'
import { leagueChangesConnected } from '@/lib/league-changes'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { sessionOwner } from '@/lib/session-cache-registry'
import { isOnline, onLifecycle } from '@/lib/lifecycle'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useDraftActivity } from '@/components/league/draft-room/useDraftActivity'
import { closeExpiredNominations, nominatePlayer, placeBid, subscribeToDraft, unsubscribeFromDraft, withdrawNomination, type DraftSearchPlayer, type DraftState } from '@/lib/draft'
import { holdPwaUpdate } from '@/lib/pwa-update-guard'
import { showAlert } from '@/lib/alert'
import { decide } from '@/lib/decision'
import { getErrorMessage } from '@/lib/shared/errors'
import {
    reportRealtimeCleanup,
    type RealtimeSubscriptionStatus,
} from '@/lib/realtime'
import { serverClockKnown, serverClockOffset, subscribeServerClock } from '@/lib/server-clock'

export type DraftTab = 'budgets' | 'history'

type AuctionRoom = DraftState & { searchResults: DraftSearchPlayer[] }
type SearchReply = { room: AuctionRoom; query: string; results: DraftSearchPlayer[]; error: string | null }
const nominationTopics = new Set(['draft', 'roster', 'inventory', 'catchup'])
const pendingRooms = new Map<string, Promise<boolean>>()

function restoredRoom(cache: { state: AuctionRoom | null } | null) {
    const room = cache?.state
    if (isOnline() && (room?.draft.status === 'in_progress' || room?.openNomination || room?.nominations.length)) return null
    return room ?? null
}

function deadlineKey(state: DraftState | null) {
    const nomination = state?.openNomination
    return state?.draft.status === 'in_progress' && nomination?.countdownExpiresAt
        ? `${state.draft.id}:${nomination.id}:${nomination.countdownExpiresAt}`
        : null
}

export function useAuctionDraftRoomController({
    draftId,
    memberId,
}: {
    draftId?: string
    memberId?: string
}) {
    const { currentLeague } = useLeagueContext()
    const viewLeagueId = currentLeague?.id
    const activity = useDraftActivity(draftId && memberId && viewLeagueId ? `${draftId}:${memberId}:${viewLeagueId}` : null)
    const { identity, epoch, capture, canRead, isCurrent, canAct, markReady, blockActions } = activity
    const cacheKey = `pancake:auction-room:v1:${sessionOwner()}:${memberId}:${draftId}`
    const [initialCache] = useState(() => readPersistentCache<{ state: AuctionRoom | null }>(cacheKey))
    const [state, setState] = useState(() => restoredRoom(initialCache))
    const [loading, setLoading] = useState(!state)
    const [stateOwner, setStateOwner] = useState(identity)
    const activeIdentityRef = useRef(identity)
    activeIdentityRef.current = identity
    const [tab, setTab] = useState<DraftTab>('budgets')
    const [loadError, setLoadError] = useState<string | null>(null)

    const [bidText, setBidText] = useState(() => String((initialCache?.state?.openNomination?.currentBidAmount ?? 0) + 1))
    const [bidToTaxi, setBidToTaxi] = useState(false)
    useEffect(() => { setBidToTaxi(false) }, [viewLeagueId, memberId, draftId])
    const [bidding, setBidding] = useState(false)
    const bidRequestRef = useRef<object | null>(null)
    const [withdrawing, setWithdrawing] = useState(false)

    const [realtimeStatus, setRealtimeStatus] =
        useState<RealtimeSubscriptionStatus | 'CONNECTING'>('CONNECTING')
    const activeDraftIdRef = useRef<string | undefined>(draftId)

    const [nominating, setNominating] = useState(false)
    const [searchQuery, setSearchQuery] = useState('')
    const [searchReply, setSearchReply] = useState<SearchReply | null>(null)
    const [submittingNom, setSubmittingNom] = useState(false)

    const [timeLeft, setTimeLeft] = useState(0)

    const lastNomIdRef = useRef<string | null>(initialCache?.state?.openNomination?.id ?? null)
    const bidTextRef = useRef(bidText)
    const expiryAttemptRef = useRef<{
        key: string; attempts: number; nextAt: number; inFlight: boolean
    } | null>(null)

    const loadSeqRef = useRef(0)
    const searchSeqRef = useRef(0)
    const pendingRefreshRef = useRef(false)
    const inFlightRef = useRef<{ epoch: number; identity: string; promise: Promise<boolean>; followUp?: () => void } | null>(null)

    useEffect(() => { bidTextRef.current = bidText }, [bidText])

    const visibleState = stateOwner === identity ? state : null
    const countdownKey = deadlineKey(visibleState)
    const countdownExpiresAt = visibleState?.openNomination?.countdownExpiresAt
    activeDraftIdRef.current = draftId

    useEffect(() => draftId ? holdPwaUpdate('auction room') : undefined, [draftId])

    useEffect(() => {
        const cached = readPersistentCache<{ state: AuctionRoom | null }>(cacheKey)
        const restored = restoredRoom(cached)
        setLoading(!restored)
        loadSeqRef.current += 1
        searchSeqRef.current += 1
        setState(restored)
        setStateOwner(identity)
        setLoadError(null)
        const cachedBidText = String((cached?.state?.openNomination?.currentBidAmount ?? 0) + 1)
        setBidText(cachedBidText)
        bidTextRef.current = cachedBidText
        bidRequestRef.current = null
        setBidding(false)
        setWithdrawing(false)
        setNominating(false)
        setSearchQuery('')
        setSearchReply(null)
        setSubmittingNom(false)
        setTimeLeft(0)
        setRealtimeStatus('CONNECTING')
        lastNomIdRef.current = cached?.state?.openNomination?.id ?? null
        expiryAttemptRef.current = null
        return () => {
            loadSeqRef.current += 1
            searchSeqRef.current += 1
        }
    }, [draftId, identity, cacheKey])

    const load = useCallback(async (options?: { force: true }) => {
        if (!draftId) return false
        if (!canRead()) { pendingRefreshRef.current = true; return false }
        const readEpoch = capture()
        const previous = inFlightRef.current?.identity === identity ? inFlightRef.current : null
        if (previous?.epoch === readEpoch) return previous.promise
        // Forced screen reads also join an unfinished request from an earlier visit.
        const preceding = pendingRooms.get(identity)
        const force = preceding !== undefined || pendingRefreshRef.current || options?.force || !serverClockKnown()
        pendingRefreshRef.current = false
        const requestedDraftId = draftId
        if (activeDraftIdRef.current !== requestedDraftId) return false
        const seq = ++loadSeqRef.current
        const current = () => isCurrent(readEpoch) && seq === loadSeqRef.current && activeDraftIdRef.current === requestedDraftId
        setLoading(true)
        const task = (async () => {
            try {
                if (preceding) {
                    await preceding
                    if (!current()) return false
                }
                const payload = viewLeagueId && memberId ? await readScreenView<AuctionRoom>(screenScope('draft-room', viewLeagueId, memberId, { draftId: requestedDraftId }), force ? { force: true } : undefined) : null
                const s = payload?.draft ? payload : null
                if (!current()) return false
                writePersistentCache(cacheKey, { state: s })
                // Invalidate the old close before React runs the next countdown effect.
                if (expiryAttemptRef.current?.key !== deadlineKey(s)) expiryAttemptRef.current = null
                setLoadError(null)

                if (s) {
                    setStateOwner(identity)
                    setState(s)
                    const nom = s.openNomination ?? null
                    if (nom?.countdownExpiresAt) {
                        const diff = Math.max(
                            0,
                            Math.floor((new Date(nom.countdownExpiresAt).getTime() - (Date.now() + serverClockOffset())) / 1000),
                        )
                        setTimeLeft(diff)
                    }

                    const nomId = nom?.id ?? null
                    const minBid = (nom?.currentBidAmount ?? 0) + 1
                    const typedValue = parseInt(bidTextRef.current, 10)
                    const typedIsStale = isNaN(typedValue) || typedValue < minBid
                    if (nomId !== lastNomIdRef.current || (nom && typedIsStale)) {
                        lastNomIdRef.current = nomId
                        if (nom) setBidText(String(minBid))
                    }
                } else {
                    setStateOwner(identity)
                    setState(null)
                    setTimeLeft(0)
                    setNominating(false)
                    lastNomIdRef.current = null
                }
                if (!pendingRefreshRef.current) markReady(readEpoch)
                return true
            } catch (e) {
                if (current()) {
                    pendingRefreshRef.current = true
                    setLoadError(getErrorMessage(e))
                }
                return false
            } finally {
                if (current()) setLoading(false)
            }
        })()
        const request = { epoch: readEpoch, identity, promise: task }
        inFlightRef.current = request
        pendingRooms.set(identity, task)
        try { return await task }
        finally {
            if (pendingRooms.get(identity) === task) pendingRooms.delete(identity)
            if (inFlightRef.current === request) {
                const { followUp } = inFlightRef.current
                inFlightRef.current = null
                followUp?.()
            }
        }
    }, [draftId, identity, capture, canRead, isCurrent, markReady, cacheKey, viewLeagueId, memberId])

    useEffect(() => {
        searchSeqRef.current += 1
        if (!canRead()) {
            pendingRefreshRef.current = true
            loadSeqRef.current += 1
        } else if (!canAct() || pendingRefreshRef.current) {
            // An existing league socket normally joins before a speculative room read would finish.
            // Bound the wait if the private channel stalls; its eventual join still forces a fresh read.
            if (!pendingRefreshRef.current && viewLeagueId && serverClockKnown() && leagueChangesConnected(viewLeagueId)) {
                const seq = loadSeqRef.current
                const timer = setTimeout(() => {
                    if (seq === loadSeqRef.current && isCurrent(epoch)) void load({ force: true })
                }, 100)
                return () => clearTimeout(timer)
            }
            void load({ force: true })
        }
    }, [epoch, canRead, canAct, load, viewLeagueId, isCurrent])

    useEffect(() => {
        if (!draftId || !memberId) return
        let active = true

        let refreshTimer: ReturnType<typeof setTimeout> | null = null
        let joining = false
        const refresh = () => { if (active && pendingRefreshRef.current) void load() }
        const trigger = (immediate = false) => {
            if (!active) return
            blockActions()
            pendingRefreshRef.current = true
            if (!canRead()) return
            const pending = inFlightRef.current
            // Join and gap recovery must wait for the old read, not for the live bid burst timer as well.
            if (pending?.identity === identity && pending.epoch === capture()) {
                if (joining) loadSeqRef.current += 1
                if (immediate || joining) pending.followUp = refresh
                else pending.followUp ??= trigger
            } else if (immediate) refresh()
            else refreshTimer ??= setTimeout(() => { refreshTimer = null; refresh() }, 250)
        }
        const channel = subscribeToDraft(draftId, null, () => trigger(), (status) => {
            if (!active) return
            if (status !== 'SUBSCRIBED') blockActions()
            setRealtimeStatus(status)
        }, async () => {
            // A request started before the join can miss bids and must not unlock bidding.
            blockActions()
            const pending = inFlightRef.current
            if (pending?.identity === identity) {
                loadSeqRef.current += 1
                await pending.promise
            }
            joining = true
            try { return active && await load({ force: true }) }
            finally { joining = false }
        })
        const stopVersion = viewLeagueId && subscribeLeagueVersion(viewLeagueId, snapshot => {
            const changes = snapshot.changes.filter(({ topic, scope }) => nominationTopics.has(topic) ||
                (Array.isArray(scope.topics) && scope.topics.some(value => nominationTopics.has(value))))
            if (!changes.length) return
            // A nomination update publishes a league version too. Both hints must use the same burst timer.
            const bidOnly = changes.every(({ topic, scope }) => topic === 'draft' && Array.isArray(scope?.tables) &&
                scope.tables.length > 0 && scope.tables.every(table => table === 'nominations' || table === 'bids'))
            trigger(!bidOnly)
        })
        return () => {
            active = false
            if (refreshTimer) clearTimeout(refreshTimer)
            if (stopVersion) stopVersion()
            reportRealtimeCleanup('auction draft', unsubscribeFromDraft(channel))
        }
    }, [draftId, memberId, identity, viewLeagueId, load, canRead, capture, blockActions])

    // The nomination deadline is server time, so the countdown and the close request run on the server's clock
    // as read from its responses.
    const clockOffset = useSyncExternalStore(subscribeServerClock, serverClockOffset, serverClockOffset)
    useEffect(() => {
        if (!draftId || !countdownKey || !countdownExpiresAt || !canRead()) return
        if (expiryAttemptRef.current?.key !== countdownKey) {
            expiryAttemptRef.current = { key: countdownKey, attempts: 0, nextAt: 0, inFlight: false }
        }
        const attempt = expiryAttemptRef.current
        const current = () => isCurrent(epoch) && expiryAttemptRef.current === attempt
        const expMs = new Date(countdownExpiresAt).getTime()
        let timer: ReturnType<typeof setInterval> | undefined
        const stop = () => { clearInterval(timer); timer = undefined }

        const computeDiff = () => {
            if (!current()) return
            const nowMs = Date.now() + clockOffset
            const diff = Math.max(0, Math.floor((expMs - nowMs) / 1000))
            setTimeLeft(diff)
            if (diff !== 0 || nowMs < expMs + 1_000 || !canAct()) return
            if (attempt.attempts >= 5) { stop(); return }
            if (attempt.inFlight || nowMs < attempt.nextAt) return
            attempt.inFlight = true
            attempt.attempts += 1
            attempt.nextAt = nowMs + [2_000, 5_000, 10_000, 30_000, 30_000][attempt.attempts - 1]
            void closeExpiredNominations(draftId)
                .then(async ({ closed }) => {
                    // The count covers a batch of drafts. Only a fresh room can retire this deadline.
                    if (!closed || !current()) return
                    const pending = inFlightRef.current
                    if (pending?.epoch === epoch && pending.identity === identity) await pending.promise
                    if (current()) await load({ force: true })
                })
                .catch(() => undefined)
                .finally(() => { attempt.inFlight = false })
        }

        const start = () => {
            timer ??= setInterval(computeDiff, 1_000)
            computeDiff()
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
    }, [countdownKey, countdownExpiresAt, clockOffset, draftId, load, canAct, canRead, isCurrent, epoch, identity])

    // The room already contains the server-ordered first page. A typed reply belongs only to that room revision.
    const searchRoom = nominating && activity.ready && visibleState?.draft.id === draftId
        && visibleState?.draft.leagueId === viewLeagueId ? visibleState : null
    const query = searchQuery.trim()
    const reply = searchReply?.room === searchRoom && searchReply.query === query ? searchReply : null
    const searchResults = query ? reply?.results ?? [] : searchRoom?.searchResults ?? []

    useEffect(() => {
        const requestId = ++searchSeqRef.current
        if (!searchRoom || !query || !draftId || !viewLeagueId || !memberId) {
            setSearchReply(null)
            return
        }
        const readEpoch = capture()
        const current = () => isCurrent(readEpoch) && canAct() && searchSeqRef.current === requestId
        const timeout = setTimeout(async () => {
            if (!current()) return
            try {
                const room = await readScreenView<AuctionRoom>(screenScope('draft-room', viewLeagueId, memberId, { draftId, query }))
                if (current()) setSearchReply({ room: searchRoom, query, results: room?.searchResults ?? [], error: null })
            } catch (e) {
                if (current()) setSearchReply({ room: searchRoom, query, results: [], error: getErrorMessage(e) })
            }
        }, 300)
        return () => clearTimeout(timeout)
    }, [query, draftId, searchRoom, epoch, canAct, capture, isCurrent, viewLeagueId, memberId])

    async function handleBid() {
        if (!canAct() || bidRequestRef.current) return
        if (!visibleState?.openNomination || !memberId || !draftId) return
        if (!realtimeConnected) {
            showAlert('Live connection unavailable', 'Reconnect to the live draft before bidding.')
            return
        }
        const requestedDraftId = draftId
        const actionEpoch = capture()

        const min = Math.max(1, (visibleState.openNomination.currentBidAmount ?? 0) + 1)

        const remaining = visibleState.budgets.find((b) => b.memberId === memberId)?.remaining ?? Infinity
        const amount = parseInt(bidText, 10)
        if (isNaN(amount) || amount < min) {
            showAlert('Invalid bid', `Enter a whole-dollar bid of at least $${min}.`)
            return
        }
        if (amount > remaining) {
            showAlert('Over budget', `You only have $${remaining} left to spend.`)
            return
        }
        const request = {}
        const decision = decide('place your bid')
        bidRequestRef.current = request
        setBidding(true)
        try {
            await placeBid(draftId, memberId, visibleState.openNomination.id, amount, bidToTaxi, visibleState.draft.leagueId)
            if (!isCurrent(actionEpoch) || activeDraftIdRef.current !== requestedDraftId) return
            await load()
        } catch (e) {
            if (isCurrent(actionEpoch) && activeDraftIdRef.current === requestedDraftId) showAlert('Bid failed', getErrorMessage(e))
            else decision.fail(e)
        } finally {
            if (bidRequestRef.current === request) {
                bidRequestRef.current = null
                if (activeIdentityRef.current === identity) setBidding(false)
            }
        }
    }

    async function handleWithdraw() {
        if (!visibleState?.openNomination || !memberId || !draftId) return
        if (!canAct()) return
        const requestedDraftId = draftId
        const actionEpoch = capture()
        const decision = decide('withdraw your nomination')
        setWithdrawing(true)
        try {
            await withdrawNomination(draftId, memberId, visibleState.openNomination.id)
            if (!isCurrent(actionEpoch) || activeDraftIdRef.current !== requestedDraftId) return
            load()
        } catch (e) {
            if (isCurrent(actionEpoch) && activeDraftIdRef.current === requestedDraftId) showAlert('Could not withdraw', getErrorMessage(e))
            else decision.fail(e)
        } finally {
            if (activeIdentityRef.current === identity) setWithdrawing(false)
        }
    }

    async function handleNominate(playerId: string) {
        if (!memberId || !draftId || !canAct()) return
        const requestedDraftId = draftId
        const actionEpoch = capture()
        if (!realtimeConnected) {
            showAlert('Live connection unavailable', 'Reconnect to the live draft before nominating a player.')
            return
        }
        const decision = decide('nominate the player')
        setSubmittingNom(true)
        try {
            await nominatePlayer(draftId, memberId, playerId)
            if (!isCurrent(actionEpoch) || activeDraftIdRef.current !== requestedDraftId) return
            setNominating(false)
            setSearchQuery('')
            setSearchReply(null)
            searchSeqRef.current += 1
            load()
        } catch (e) {
            if (isCurrent(actionEpoch) && activeDraftIdRef.current === requestedDraftId) showAlert('Nomination failed', getErrorMessage(e))
            else decision.fail(e)
        } finally {
            if (activeIdentityRef.current === identity) setSubmittingNom(false)
        }
    }

    function cancelNominating() {
        setNominating(false)
        setSearchQuery('')
        setSearchReply(null)
        searchSeqRef.current += 1
    }

    const realtimeConnected = realtimeStatus === 'SUBSCRIBED' && activity.ready

    const closedNominations = useMemo(
        () =>
            visibleState
                ? visibleState.nominations.filter((n) => n.status !== 'open').reverse()
                : [],
        [visibleState],
    )
    const budgetByMember = useMemo(
        () => new Map((visibleState?.budgets ?? []).map((b) => [b.memberId, b])),
        [visibleState],
    )
    const wonCountByMember = useMemo(() => {
        const counts = new Map<string, number>()
        for (const n of closedNominations) {
            if (n.status !== 'sold' || !n.winningMemberId) continue
            counts.set(n.winningMemberId, (counts.get(n.winningMemberId) ?? 0) + 1)
        }
        return counts
    }, [closedNominations])

    const refresh = useCallback(async () => { await load() }, [load])

    return {
        state: visibleState,
        loading: stateOwner === identity ? loading : true,
        tab,
        setTab,
        loadError: loadError ?? (realtimeStatus !== 'SUBSCRIBED' && realtimeStatus !== 'CONNECTING'
            ? 'Live draft connection lost. Tap to retry.'
            : null),
        bidText,
        bidToTaxi,
        setBidToTaxi,        setBidText,
        bidding,
        withdrawing,
        nominating,
        setNominating,
        searchQuery,
        setSearchQuery,
        searchResults,
        searchLoading: Boolean(query && !reply),
        searchError: reply?.error ?? null,
        submittingNom,
        timeLeft,
        closedNominations,
        budgetByMember,
        wonCountByMember,
        realtimeConnected,
        actionsReady: activity.ready,
        canAct,
        isCurrentVisit: activity.isCurrentVisit,
        refresh,
        handleBid,
        handleWithdraw,
        handleNominate,
        cancelNominating,
    }
}
