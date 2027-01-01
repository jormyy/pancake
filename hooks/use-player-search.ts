import type { StatsWindowDays } from '@/lib/stats-window'
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import type { VirtualListRef } from '@/components/ui/VirtualList'
import { useScreenView } from '@/hooks/use-screen-view'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { usePanelActivity } from '@/contexts/panel-activity'
import { cachedScreenView, invalidateScreenView, readScreenView, revalidateScreenVersion, saveScreenView, screenCacheKey, type ScreenEnvelope, type ScreenScope } from '@/lib/cache/screen-cache'
import { mergePlayerPage, playerPageOffset, type PlayerPages } from '@/lib/cache/player-pages'
import { sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { compareLeagueVersions, leagueVersionSnapshot } from '@/lib/league-version'
import { leagueSnapshotRevision, leagueVersionsConnected, listenForLeagueChanges } from '@/lib/league-changes'
import { onLifecycle, readsAllowed } from '@/lib/lifecycle'
import { screenScope } from '@/lib/cache/screen-scope'
import { playerSupportData, type PlayersView } from '@/lib/cache/view-types'
import { applyVisiblePlayerTotals, type PlayerRow, type VisiblePlayerTotals } from '@/lib/players'
import type { OwnedEntry } from '@/lib/roster'
import { previewPlayers, type SearchView } from '@/lib/player-search-preview'
import { useLeagueDay } from '@/hooks/use-league-day'
import { currentSeasonYear } from '@/lib/shared/season'
import { activePlayerFilterCount, type PlayerAvailabilityFilter, type PlayerPlayingFilter, type PlayerSearchHealthFilter } from '@/lib/player-search-state'
import { PLAYER_SEARCH_SORT_OPTIONS, readPlayerSort, savePlayerSort, compareDynastyPlayers, type PlayerSearchSortDir, type PlayerSearchSortMode } from '@/lib/player-search-sort'
import { useRememberedState } from '@/lib/view-memory'
import type { ScoringSettings } from '@pancake/core'

export const SORT_OPTIONS = PLAYER_SEARCH_SORT_OPTIONS
type PlayerTotalsSnapshot = { key: string; rows: Map<string, { row: VisiblePlayerTotals | null; readAt: number }> }

// Claim unmounts the tab. Only the exact in-memory page that finished a check may
// carry that check across Back; a restored copy or a replacement has no proof.
type ActionPage = ScreenEnvelope<SearchView>
const verifiedPages = new WeakMap<ActionPage, { generation: number; revision: string | null; checkedAt: number; continuity: number }>()
// Hidden Activity trees have no listeners, so an interruption must also expire
// proofs for pages whose component is currently detached.
let continuity = 0
onLifecycle(['hidden', 'offline', 'rejoin'], () => { continuity += 1 })

function currentPage(page: ActionPage, generation: number) {
    const { accountId, leagueId, memberId } = page.scope
    const { context } = page.value
    // The context's stale bit tracks the statistics queue. view_players reads
    // ownership, waivers and pending claims directly, under the league version.
    if (!leagueId || !memberId || sessionOwner() !== accountId || generation !== sessionGeneration() || !readsAllowed()
        || page.dirty || context.leagueId !== leagueId || context.memberId !== memberId || context.seasonId !== page.scope.seasonId
        || cachedScreenView(page.lookupScope ?? page.scope) !== page) return false
    const version = leagueVersionSnapshot(leagueId)
    return !version.needsVerification && page.version === version.version
}

function useRowActions(scope: ScreenScope | null, view: ReturnType<typeof useScreenView<SearchView>>, enabled: boolean, generation: number) {
    const { data, offline, refresh } = view
    const key = scope && screenCacheKey(scope)
    const leagueId = scope?.leagueId
    const memberId = scope?.memberId ?? undefined
    const page = scope && data ? cachedScreenView<SearchView>(scope) : undefined
    const active = enabled && !offline && Boolean(key) && readsAllowed()
    const visit = continuity
    const revision = useSyncExternalStore(
        useCallback((notify: () => void) => active && leagueId ? listenForLeagueChanges(leagueId, notify) : () => {}, [leagueId, active]),
        () => active && leagueId ? leagueSnapshotRevision(leagueId, 'support', memberId) : null,
        () => null,
    )
    // A restored Saved page can render before its check even starts. Only a
    // completed read of this key and generation can establish a new proof.
    const reading = useRef<{ key: string; generation: number; visit: number; page?: ActionPage; revision?: string | null } | null>(null)
    const local = useRef<ActionPage | null>(null)
    // KeptTabs disconnects effects without rendering an inactive Players tree.
    useLayoutEffect(() => () => {
        local.current = null
        reading.current = null
    }, [active, key, generation, visit])
    const waiting = view.loading || view.refreshing
    const completed = active && !waiting && reading.current?.key === key && reading.current.generation === generation && reading.current.visit === visit
        && (!reading.current.page || reading.current.page === page)
    const checked = page && verifiedPages.get(page)
    const priorCheck = checked ?? (completed && reading.current?.page ? reading.current : undefined)
    const changed = priorCheck && priorCheck.revision !== revision
    const version = active && leagueId ? leagueVersionSnapshot(leagueId) : undefined
    const unconfirmed = version?.needsVerification
    const awaitingVersion = Boolean(completed && version && page && !page.dirty && !checked && page.value === data
        && (unconfirmed || compareLeagueVersions(page.version, version.version) < 0))
    const confirming = Boolean(awaitingVersion && unconfirmed)
    // A live check can serve its own visit without a stream. Reuse on a later
    // visit also requires continuous hints and the cache's version freshness window.
    const retained = useCallback(() => {
        const proof = page && verifiedPages.get(page)
        return page && leagueId && proof?.generation === generation && proof.continuity === continuity
            && (local.current === page || leagueVersionsConnected(leagueId, page.version, proof.checkedAt))
    }, [page, generation, leagueId])
    const actionsPending = !active || changed || !(completed || retained()) || !page || page.value !== data || !currentPage(page, generation)
    useLayoutEffect(() => {
        if (page && completed && reading.current && !actionsPending) {
            local.current = page
            verifiedPages.set(page, { generation, revision, checkedAt: Date.now(), continuity: visit })
        }
        if (!active || local.current !== page) local.current = null
        if (page && (offline || view.error)) verifiedPages.delete(page)
        reading.current = active && waiting && key ? { key, generation, visit }
            : awaitingVersion && key ? { key, generation, visit, page, revision } : null
    }, [active, waiting, key, completed, awaitingVersion, actionsPending, page, generation, visit, revision, offline, view.error])
    // A skipped tail request must not certify a different page published under the same key.
    const pageMerged = useCallback(() => {
        if (!scope || !key || !active || visit !== continuity) return
        const merged = cachedScreenView<SearchView>(scope)
        if (merged) reading.current = { key, generation, visit, page: merged, revision }
    }, [scope, key, active, visit, generation, revision])
    useEffect(() => {
        if (!active || !page || page.dirty || !readsAllowed()) return
        if (changed) invalidateScreenView(page.lookupScope ?? page.scope)
        // A watch event can advance the league before the new Saved key enters
        // the cache. Let the cache verify or replace that reply, keeping rows visible.
        else if (awaitingVersion && !unconfirmed) void refresh()
    }, [active, changed, page, awaitingVersion, unconfirmed, refresh])
    // Confirming the same version publishes no cache change. The screen still
    // needs to re-evaluate the pending reply when that live check finishes.
    const [, versionChecked] = useReducer((count: number) => count + 1, 0)
    const accountId = scope?.accountId
    useEffect(() => {
        if (!unconfirmed || !leagueId || !memberId || !accountId || !readsAllowed()) return
        let live = true
        void revalidateScreenVersion(screenScope('players', leagueId, memberId, {}, accountId)).then(() => {
            if (!live) return
            if (leagueVersionSnapshot(leagueId).needsVerification) void refresh()
            else versionChecked()
        }, () => { if (live) void refresh() })
        return () => { live = false }
    }, [leagueId, memberId, accountId, unconfirmed, refresh])
    const actionsChanged = useCallback(() => !page || !leagueId || !currentPage(page, generation) || !retained()
        || verifiedPages.get(page)?.revision !== leagueSnapshotRevision(leagueId, 'support', memberId), [page, generation, leagueId, memberId, retained])
    const refreshView = useCallback((...args: Parameters<typeof refresh>) => {
        if (args[0] && page) verifiedPages.delete(page)
        return refresh(...args)
    }, [page, refresh])
    return { actionsPending, actionsChanged, confirming, pageMerged, refreshView: scope ? refreshView : refresh }
}

function useSearchQuery(key: string | undefined, query: string) {
    // Each visit starts at its restored text, even if we return to the same key within 250 ms.
    const generation = sessionGeneration()
    const [visit, setVisit] = useState({ key, generation, query })
    const input = useMemo(() => ({ visit, query }), [visit, query])
    const settled = useDebouncedValue(input, 250)
    const current = settled.visit === visit ? settled.query : visit.query
    // Clearing also resets the starting point for typing again before the old debounce expires.
    if (visit.key !== key || visit.generation !== generation || (!query && current)) {
        setVisit({ key, generation, query })
        return query
    }
    return current
}

function playerScoringSettings(value: unknown): ScoringSettings | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])))
}

export function usePlayerSearch(leagueId: string | null, _ownedMap: Map<string, OwnedEntry>, _waiverIds: Set<string>, currentMemberId?: string, options: { rowActions?: boolean; enabled?: boolean; online?: boolean; focused?: boolean; ownerId?: string; admitted?: boolean; initialLiveStats?: boolean; scoringSettings?: unknown; includePlayerIds?: string[]; defaultAvailability?: PlayerAvailabilityFilter; memoryKey?: string } = {}) {
    const panelActive = usePanelActivity()
    const defaultAvailability = options.defaultAvailability ?? 'free_agents'
    const { memoryKey } = options
    const [query, setQuery] = useRememberedState(memoryKey, 'query', '')
    const [position, setPosition] = useRememberedState(memoryKey, 'position', 'ALL')
    const [selectedTeams, setSelectedTeams] = useRememberedState<string[]>(memoryKey, 'teams', [])
    const [playingFilter, setPlayingFilter] = useRememberedState<PlayerPlayingFilter>(memoryKey, 'playing', 'all')
    const [sortMode, setSortMode] = useState<PlayerSearchSortMode>(() => readPlayerSort().mode)
    const [sortDir, setSortDir] = useState<PlayerSearchSortDir>(() => readPlayerSort().dir)
    const previousSort = useRef({ mode: sortMode, dir: sortDir })
    useEffect(() => {
        // Activity replays effects for every retained panel, including ones the user did not edit.
        if (previousSort.current.mode === sortMode && previousSort.current.dir === sortDir) return
        previousSort.current = { mode: sortMode, dir: sortDir }
        savePlayerSort(previousSort.current)
    }, [sortMode, sortDir])
    const [health, setHealth] = useRememberedState<PlayerSearchHealthFilter>(memoryKey, 'health', 'all')
    const [availabilityFilter, setAvailabilityFilter] = useRememberedState<PlayerAvailabilityFilter>(memoryKey, 'availability', defaultAvailability)
    const [rookiesOnly, setRookiesOnly] = useRememberedState(memoryKey, 'rookiesOnly', false)
    const [draftAgeBefore, setDraftAgeBefore] = useRememberedState<number | null>(memoryKey, 'draftAgeBefore', null)
    const order = draftAgeBefore == null ? { sortBy: sortMode, sortDir } : { sortBy: 'draft_age', sortDir: 'asc', draftAgeBefore }
    const [selectedStatsDays, setStatsDays] = useRememberedState<StatsWindowDays>(memoryKey, 'statsDays', null)
    const statsDays = availabilityFilter === 'mine' ? null : selectedStatsDays
    const statsDate = useLeagueDay('America/New_York')
    const [seasonYear, setSeasonYear] = useRememberedState<number | null>(memoryKey, 'seasonYear', null)
    const trimmedQuery = query.trim()
    const debouncedQuery = useSearchQuery(memoryKey, trimmedQuery)
    const typing = trimmedQuery !== debouncedQuery
    const listRef = useRef<VirtualListRef>(null)
    const includePlayerIds = options.includePlayerIds
    const hasEmptyInclude = includePlayerIds !== undefined && includePlayerIds.length === 0
    const scope = options.ownerId && leagueId && currentMemberId && !hasEmptyInclude ? screenScope('players', leagueId, currentMemberId, { query: debouncedQuery, position, teams: selectedTeams, playing: playingFilter, availability: availabilityFilter, ...(includePlayerIds ? { includePlayerIds } : {}), rookiesOnly, health, ...order, ...(statsDays === null ? (seasonYear === null ? {} : { seasonYear }) : { statsDays, statsDate }), limit: 20 }, options.ownerId) : null
    const enabled = options.enabled !== false && options.focused !== false && panelActive
    const view = useScreenView<SearchView>(scope, enabled)
    const key = scope ? screenCacheKey(scope) : null
    const generation = sessionGeneration()
    const owner = JSON.stringify([generation, options.ownerId, currentMemberId, leagueId, scope?.params?.date, statsDate, includePlayerIds !== undefined])
    const period = JSON.stringify([seasonYear, statsDays])
    type Result = { owner: string; key: string; period: string; view: SearchView; rows: PlayerRow[]; window: boolean }
    const last = useRef<Result | null>(null)
    // A profile unmounts the tab and can change the Saved key. Only restore a projection source, never seed the new key.
    const savedVisit = includePlayerIds ? memoryKey : undefined
    const [remembered, remember] = useRememberedState<Result | null>(savedVisit, 'savedResult', null)
    const candidate = last.current ?? (savedVisit && options.enabled !== false ? remembered : null)
    const prior = scope && candidate?.owner === owner ? candidate : null
    const previous = prior?.view
    const unknownDraftAge = draftAgeBefore !== null && previous?.players.some(row => !row.draft_age)
    const unknownGames = playingFilter !== 'all' && !previous?.weekDays?.some(day => day.date === previous.context.today)
    const projected = useMemo(() => {
        if (!previous) return
        if (!typing && prior?.key === key) return previous.players
        return previewPlayers(previous, {
            query: trimmedQuery, position, teams: selectedTeams, playing: unknownGames ? 'all' : playingFilter, availability: availabilityFilter,
            includePlayerIds, rookiesOnly, health, draftAgeBefore: unknownDraftAge ? null : draftAgeBefore,
        })
    }, [previous, typing, prior?.key, key, trimmedQuery, position, selectedTeams, playingFilter, availabilityFilter, includePlayerIds, rookiesOnly, health, draftAgeBefore, unknownGames, unknownDraftAge])
    // A matching first page isn't a replacement for a visible, longer window. Read the new tail
    // under its own key before switching over; never seed that cache with projected rows.
    const extending = Boolean(!typing && projected && view.data?.hasMore && playerPageOffset(view.data) < projected.length
        && view.data.players.every((row, index) => projected[index]?.id === row.id))
    const preview = Boolean(prior && (typing || !view.data || extending))
    const display = preview ? previous : view.data
    const latestKey = useRef(key)
    latestKey.current = key
    const [loadingMore, setLoadingMore] = useState(false)
    const [pageError, setPageError] = useState<Error | null>(null)
    const sequence = useRef(0)
    const pending = useRef(false)
    // A cached page can reach the end in the child's first passive effect, before a parent effect would clear the old request.
    useLayoutEffect(() => { sequence.current += 1; pending.current = false; setLoadingMore(false); setPageError(null) }, [key, generation, typing])
    const error = view.error ?? pageError
    const { refreshView, actionsPending, actionsChanged, confirming, pageMerged } = useRowActions(options.rowActions ? scope : null, view,
        enabled && options.online !== false && !error, generation)
    const cold = confirming && !preview && !prior?.rows.length
    const retry = useCallback(() => { setPageError(null); void refreshView(true) }, [refreshView])
    const refreshIfChanged = useCallback(() => { void refreshView() }, [refreshView])
    const canPage = enabled && !typing && !view.offline && !view.refreshing && !error && view.data?.hasMore
    const loadMore = useCallback(async () => {
        if (!scope || !canPage || pending.current || latestKey.current !== key || sessionGeneration() !== generation) return
        const previous = cachedScreenView<PlayerPages>(scope)?.value
        if (!previous?.hasMore) return
        const offset = playerPageOffset(previous)
        const request = ++sequence.current
        pending.current = true
        setLoadingMore(true)
        try {
            const nextScope = { ...scope, params: { ...scope.params, offset } }
            const next = await readScreenView<PlayersView>(nextScope, { force: true })
            if (sequence.current !== request || latestKey.current !== key || sessionGeneration() !== generation) return
            const current = cachedScreenView<PlayerPages>(scope)
            if (!current) throw new Error('Player results changed. Please refresh.')
            if (current.value.hasMore && playerPageOffset(current.value) === offset
                && current.value.players.every((player, i) => player.id === previous.players[i]?.id)) {
                saveScreenView(scope, mergePlayerPage(current.value, next, offset), cachedScreenView(nextScope)?.version ?? current.version)
                pageMerged()
            }
            setPageError(null)
        } catch (cause) { if (sequence.current === request) setPageError(cause instanceof Error ? cause : new Error(String(cause))) }
        finally { if (sequence.current === request) { pending.current = false; setLoadingMore(false) } }
    }, [scope, canPage, key, generation, pageMerged])
    useEffect(() => {
        if (extending && canPage && !loadingMore) void loadMore()
    }, [extending, canPage, loadingMore, loadMore])
    const scoring = useMemo(() => playerScoringSettings(options.scoringSettings), [options.scoringSettings])
    const totals = useMemo(() => new Map((display?.visibleTotals ?? []).map(row => [row.player_id, row])), [display])
    const previousOnly = preview && (prior?.period !== period || unknownDraftAge || unknownGames)
    const rows = preview ? projected : display?.players
    const players = useMemo(() => {
        if (!rows || previousOnly) return []
        const sorted = draftAgeBefore == null && sortMode === 'dynasty' ? [...rows].sort(compareDynastyPlayers) : rows
        return sorted.map(player => {
            const row = totals.get(player.id)
            return row && statsDays === null ? applyVisiblePlayerTotals(player, row, scoring) : player
        })
    }, [rows, previousOnly, totals, scoring, sortMode, draftAgeBefore, statsDays])
    const previousRows = useMemo(() => {
        if (!previousOnly || !prior || !rows) return
        const visible = new Set(rows.map(row => row.id))
        return prior.rows.filter(row => visible.has(row.id))
    }, [previousOnly, prior, rows])
    useLayoutEffect(() => {
        if (!key || last.current?.owner !== owner) last.current = null
        if (!cold && !preview && !typing && key && view.data) {
            last.current = { owner, key, period, view: view.data, rows: players, window: statsDays !== null }
            if (savedVisit && (remembered?.key !== key || remembered.view !== view.data)) remember(last.current)
        }
    }, [key, owner, period, cold, preview, typing, view.data, players, statsDays, savedVisit, remembered, remember])
    const support = useMemo(() => display ? playerSupportData(display) : null, [display])
    const totalsSnapshot = useMemo<PlayerTotalsSnapshot>(() => ({ key: JSON.stringify([JSON.stringify([options.ownerId, currentMemberId, leagueId]), leagueId, players[0]?.stats_season_year ?? seasonYear ?? currentSeasonYear()]), rows: new Map(players.map(player => [player.id, { row: totals.get(player.id) ?? null, readAt: Date.now() }])) }), [players, totals, options.ownerId, currentMemberId, leagueId, seasonYear])
    const activeFilterCount = useMemo(() => activePlayerFilterCount({ query, position, selectedTeams, playingFilter, availabilityFilter, defaultAvailability, rookiesOnly, draftAgeBefore, health, sortMode, seasonYear, statsDays }), [query, position, selectedTeams, playingFilter, availabilityFilter, defaultAvailability, rookiesOnly, draftAgeBefore, health, sortMode, seasonYear, statsDays])
    const clearAllFilters = useCallback(() => { setQuery(''); setPosition('ALL'); setSelectedTeams([]); setPlayingFilter('all'); setAvailabilityFilter(defaultAvailability); setRookiesOnly(false); setDraftAgeBefore(null); setHealth('all'); setSortMode('fpts'); setSortDir('desc'); setSeasonYear(null); setStatsDays(null) }, [defaultAvailability, setAvailabilityFilter, setDraftAgeBefore, setHealth, setPlayingFilter, setPosition, setQuery, setRookiesOnly, setSeasonYear, setSelectedTeams, setStatsDays])
    const isSnapshot = preview || !enabled || typing || view.offline || !view.loaded || view.refreshing || Boolean(error)
    const nextPageKey = !isSnapshot && canPage && key && view.data
        ? `${generation}:${key}:${playerPageOffset(view.data)}`
        : null
    return { search: { query, setQuery }, position: { value: position, setValue: setPosition }, teamPicker: { selectedTeams, setSelectedTeams }, availability: { weekDays: display?.weekDays ?? [] }, playing: { value: playingFilter, setValue: setPlayingFilter }, sort: { mode: sortMode, setMode: setSortMode, dir: sortDir, setDir: setSortDir }, health: { value: health, setValue: setHealth }, availabilityFilter: { value: availabilityFilter, setValue: setAvailabilityFilter }, draftAgeAvailable: display?.supportsDraftAge === true || draftAgeBefore != null, toggles: { rookiesOnly, setRookiesOnly, draftAgeBefore, setDraftAgeBefore }, season: { value: seasonYear, setValue: setSeasonYear }, statsWindow: { days: statsDays, setDays: setStatsDays, range: view.data?.statsWindow }, results: { players: cold ? [] : players, totalsSnapshot, actionsPending: preview || typing || actionsPending, actionsChanged, loading: view.loading || cold, refreshing: view.refreshing, loadingMore: loadingMore && !extending, error, listRef, nextPageKey, loadMore, retry, refreshIfChanged, isSnapshot, preview, previousRows, previousWindow: prior?.window }, activeFilterCount, clearAllFilters, support, refresh: refreshView }
}

export function useVisiblePlayerRows(players: PlayerRow[], _leagueId: string | null, _seasonYear: number | null, _scoringSettings: unknown, _options: { enabled: boolean; ownerKey: string; initialTotals?: PlayerTotalsSnapshot | null }) {
    return { rows: players }
}
