import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useFacts } from '@/hooks/use-facts'
import { useScope } from '@/hooks/use-scope'
import { useScreenView } from '@/hooks/use-screen-view'
import { screenScope } from '@/lib/cache/screen-scope'
import { rosterViewData, type TradeBlockView } from '@/lib/cache/view-types'
import { addTradeBlockItem, removeTradeBlockItem, withTradeBlockStats, type TradeBlockItem, type TradePickItem } from '@/lib/trades'
import type { RosterPlayer } from '@/lib/roster'
import { isTradeableRosterPlayer } from '@/lib/trade-assets'
import { showAlert } from '@/lib/alert'
import { decide } from '@/lib/decision'
import { mutationBadgeSnapshot, pendingMutations, subscribeMutations, type QueuedMutation } from '@/lib/cache/mutation-queue'
import { isOnline } from '@/lib/lifecycle'
import { sessionOwner } from '@/lib/session-cache-registry'
import { EMPTY_AVG_MAP, EMPTY_STATS_MAP } from '@/lib/roster-stats'

type BlockTarget = string | TradeBlockItem

function pendingBlockRows(jobs: readonly QueuedMutation[], owner: string | null | undefined, memberId: string) {
    const ids = new Set<string>()
    for (const job of jobs) {
        if (job.accountId !== owner || job.permanent || !job.rowIds.includes(memberId)) continue
        // Note writes upsert by asset; removals address the listing itself and may lack a league ID.
        if (job.path === '/trades/block') for (const id of job.rowIds) ids.add(id)
        const removed = job.path.match(/^\/trades\/block\/([^/]+)\/remove$/)
        if (removed) ids.add(removed[1])
    }
    return (target: BlockTarget) => typeof target === 'string' ? ids.has(target)
        : ids.has(target.id) || ids.has(target.asset.kind === 'pick' ? target.asset.pickId : target.asset.playerId)
}

export function useTradeBlock(memberId: string, leagueId: string, canMutate = true, options: { visible?: boolean; allowInactive?: boolean; accountId?: string | null } = {}) {
    const owner = options.accountId === undefined ? sessionOwner() : options.accountId
    const view = useScreenView<TradeBlockView>(owner && memberId && leagueId ? screenScope('trade-block', leagueId, memberId, {}, owner) : null, options.visible !== false)
    const refreshView = view.refresh
    const data = useMemo(() => view.data ? rosterViewData(view.data) : undefined, [view.data])
    const avgMap = data?.avgMap ?? EMPTY_AVG_MAP
    const avgStatsMap = data?.avgStatsMap ?? EMPTY_STATS_MAP
    const items = useMemo(() => withTradeBlockStats(view.data?.items ?? [], avgMap, avgStatsMap), [view.data, avgMap, avgStatsMap])
    const membership = JSON.stringify([owner, leagueId, memberId])
    const [action, setAction] = useState<{ membership: string; busyId: string | null; error: string | null }>()
    const scope = useScope(owner, memberId, leagueId)
    const facts = useFacts({ member: memberId, league: leagueId })
    const enabled = useRef(canMutate)
    enabled.current = canMutate
    const queue = useRef(Promise.resolve())
    const refresh = useCallback(() => { setAction(previous => previous?.error ? undefined : previous); return refreshView(true) }, [refreshView])
    const jobs = useSyncExternalStore(subscribeMutations, mutationBadgeSnapshot, mutationBadgeSnapshot)
    const pending = useMemo(() => pendingBlockRows(jobs, owner, memberId), [jobs, owner, memberId])
    const mutate = useCallback((target: BlockTarget, operation: () => Promise<unknown>) => {
        const ticket = scope.ticket()
        if (!ticket.live() || !enabled.current || !owner || pending(target)) return Promise.resolve(false)
        const id = typeof target === 'string' ? target : target.id
        // Offline the API writes synchronously. Never wait behind an earlier server reply
        // to store a different row or to tell the person this device refused the write.
        const offline = !isOnline()
        const decision = decide('change your trade block', facts.ticket())
        const run = async () => {
            if (!decision.stands() || (!isOnline() && owner !== sessionOwner())) return false
            if (!enabled.current) return decision.stop('Your trade block changed. Check it and try again.')
            // The same handler can run twice before React sees the first queued row.
            if (pendingBlockRows(pendingMutations(owner), owner, memberId)(target)) return false
            const busy = { membership, busyId: id, error: null }
            if (!offline) setAction(busy)
            // Activity suspends the feedback scope when the tab hides, not the submitted write.
            const release = () => setAction(current => current === busy ? undefined : current)
            try {
                await operation()
                if (!ticket.live()) return false
                await refresh()
                return true
            } catch (cause) {
                if (!ticket.live()) { decision.fail(cause); return false }
                const error = cause instanceof Error ? cause.message : 'Could not update trade block.'
                if (offline) showAlert('Trade Block change not saved', error)
                else ticket.commit(() => setAction(current => current === busy ? { membership, busyId: null, error } : current))
                return false
            } finally {
                if (!offline) release()
            }
        }
        if (offline) return run()
        const task = queue.current.then(run)
        queue.current = task.then(() => {})
        return task
    }, [owner, memberId, membership, pending, scope, facts, refresh])
    const addPlayer = useCallback((player: RosterPlayer) => mutate(player.players.id, () => addTradeBlockItem({ memberId, leagueId, playerId: player.players.id })).then(() => {}), [memberId, leagueId, mutate])
    const addPick = useCallback((pick: TradePickItem) => mutate(pick.pickId, () => addTradeBlockItem({ memberId, leagueId, pickId: pick.pickId })).then(() => {}), [memberId, leagueId, mutate])
    const removeItem = useCallback((item: TradeBlockItem) => mutate(item, () => removeTradeBlockItem(item.id, memberId)).then(() => {}), [memberId, mutate])
    const setNote = useCallback((item: TradeBlockItem, note: string) => item.memberId === memberId ? mutate(item, () => addTradeBlockItem({ memberId, leagueId, note, playerId: item.asset.kind === 'player' ? item.asset.playerId : null, pickId: item.asset.kind === 'pick' ? item.asset.pickId : null })) : Promise.resolve(false), [memberId, leagueId, mutate])
    return { items, pending, seasonId: view.data?.context?.seasonId, picks: view.data?.picks ?? [], hasData: view.loaded, displayReady: view.loaded || Boolean(view.error), roster: (data?.roster ?? []).filter(player => isTradeableRosterPlayer(player, options.allowInactive ?? false)), avgMap, avgStatsMap, loading: view.loading, refreshing: view.refreshing, error: view.error?.message ?? null, actionError: action?.membership === membership ? action.error : null, busyId: action?.membership === membership ? action.busyId : null, refresh, addPlayer, addPick, removeItem, setNote }
}
