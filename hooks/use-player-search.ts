import type { StatsWindowDays } from '@/lib/stats-window'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { VirtualListRef } from '@/components/ui/VirtualList'
import { useScreenView } from '@/hooks/use-screen-view'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { usePanelActivity } from '@/contexts/panel-activity'
import { cachedScreenView, readScreenView, saveScreenView, screenCacheKey } from '@/lib/cache/screen-cache'
import { mergePlayerPage, playerPageOffset, type PlayerPages } from '@/lib/cache/player-pages'
import { sessionGeneration } from '@/lib/session-cache-registry'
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

export function usePlayerSearch(leagueId: string | null, _ownedMap: Map<string, OwnedEntry>, _waiverIds: Set<string>, currentMemberId?: string, options: { enabled?: boolean; online?: boolean; focused?: boolean; ownerId?: string; admitted?: boolean; initialLiveStats?: boolean; scoringSettings?: unknown; includePlayerIds?: string[]; defaultAvailability?: PlayerAvailabilityFilter; memoryKey?: string } = {}) {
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
    const refreshView = view.refresh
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
    const retry = useCallback(() => { setPageError(null); void refreshView(true) }, [refreshView])
    const refreshIfChanged = useCallback(() => { void refreshView() }, [refreshView])
    const error = view.error ?? pageError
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
            }
            setPageError(null)
        } catch (cause) { if (sequence.current === request) setPageError(cause instanceof Error ? cause : new Error(String(cause))) }
        finally { if (sequence.current === request) { pending.current = false; setLoadingMore(false) } }
    }, [scope, canPage, key, generation])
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
        if (!preview && !typing && key && view.data) {
            last.current = { owner, key, period, view: view.data, rows: players, window: statsDays !== null }
            if (savedVisit && (remembered?.key !== key || remembered.view !== view.data)) remember(last.current)
        }
    }, [key, owner, period, preview, typing, view.data, players, statsDays, savedVisit, remembered, remember])
    const support = useMemo(() => display ? playerSupportData(display) : null, [display])
    const totalsSnapshot = useMemo<PlayerTotalsSnapshot>(() => ({ key: JSON.stringify([JSON.stringify([options.ownerId, currentMemberId, leagueId]), leagueId, players[0]?.stats_season_year ?? seasonYear ?? currentSeasonYear()]), rows: new Map(players.map(player => [player.id, { row: totals.get(player.id) ?? null, readAt: Date.now() }])) }), [players, totals, options.ownerId, currentMemberId, leagueId, seasonYear])
    const activeFilterCount = useMemo(() => activePlayerFilterCount({ query, position, selectedTeams, playingFilter, availabilityFilter, defaultAvailability, rookiesOnly, draftAgeBefore, health, sortMode, seasonYear, statsDays }), [query, position, selectedTeams, playingFilter, availabilityFilter, defaultAvailability, rookiesOnly, draftAgeBefore, health, sortMode, seasonYear, statsDays])
    const clearAllFilters = useCallback(() => { setQuery(''); setPosition('ALL'); setSelectedTeams([]); setPlayingFilter('all'); setAvailabilityFilter(defaultAvailability); setRookiesOnly(false); setDraftAgeBefore(null); setHealth('all'); setSortMode('fpts'); setSortDir('desc'); setSeasonYear(null); setStatsDays(null) }, [defaultAvailability, setAvailabilityFilter, setDraftAgeBefore, setHealth, setPlayingFilter, setPosition, setQuery, setRookiesOnly, setSeasonYear, setSelectedTeams, setStatsDays])
    const isSnapshot = preview || !enabled || typing || view.offline || !view.loaded || view.refreshing || Boolean(error)
    const nextPageKey = !isSnapshot && canPage && key && view.data
        ? `${generation}:${key}:${playerPageOffset(view.data)}`
        : null
    return { search: { query, setQuery }, position: { value: position, setValue: setPosition }, teamPicker: { selectedTeams, setSelectedTeams }, availability: { weekDays: display?.weekDays ?? [] }, playing: { value: playingFilter, setValue: setPlayingFilter }, sort: { mode: sortMode, setMode: setSortMode, dir: sortDir, setDir: setSortDir }, health: { value: health, setValue: setHealth }, availabilityFilter: { value: availabilityFilter, setValue: setAvailabilityFilter }, draftAgeAvailable: display?.supportsDraftAge === true || draftAgeBefore != null, toggles: { rookiesOnly, setRookiesOnly, draftAgeBefore, setDraftAgeBefore }, season: { value: seasonYear, setValue: setSeasonYear }, statsWindow: { days: statsDays, setDays: setStatsDays, range: view.data?.statsWindow }, results: { players, totalsSnapshot, loading: view.loading, refreshing: view.refreshing, loadingMore: loadingMore && !extending, error, listRef, nextPageKey, loadMore, retry, refreshIfChanged, isSnapshot, preview, previousRows, previousWindow: prior?.window }, activeFilterCount, clearAllFilters, support, refresh: refreshView }
}

export function useVisiblePlayerRows(players: PlayerRow[], _leagueId: string | null, _seasonYear: number | null, _scoringSettings: unknown, _options: { enabled: boolean; ownerKey: string; initialTotals?: PlayerTotalsSnapshot | null }) {
    return { rows: players }
}
