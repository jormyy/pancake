import type { OwnedEntry } from '@/lib/roster'
import type {
    PlayerSearchSortDir,
    PlayerSearchSortMode,
} from '@/lib/player-search-sort'

export type PlayerSearchHealthFilter = 'all' | 'healthy' | 'gtd' | 'out' | 'ir'
export type PlayerAvailabilityFilter = 'all' | 'free_agents' | 'waivers' | 'rostered' | 'mine'
export type PlayerPlayingFilter = 'all' | 'today' | 'not_today'

export const PLAYER_POSITION_FILTERS = [
    { key: 'ALL', label: 'All' },
    { key: 'PG', label: 'PG' },
    { key: 'SG', label: 'SG' },
    { key: 'SF', label: 'SF' },
    { key: 'PF', label: 'PF' },
    { key: 'C', label: 'C' },
    { key: 'G', label: 'G' },
    { key: 'F', label: 'F' },
] as const
export const PLAYER_AVAILABILITY_FILTERS = [
    { key: 'all', label: 'All players' },
    { key: 'free_agents', label: 'Free agents' },
    { key: 'waivers', label: 'On waivers' },
    { key: 'rostered', label: 'Rostered' },
    { key: 'mine', label: 'My team' },
] as const
export const PLAYER_SAVED_AVAILABILITY_FILTERS = [
    { key: 'all', label: 'All saved' },
    { key: 'free_agents', label: 'Free agents' },
] as const
export const PLAYER_HEALTH_FILTERS = [
    { key: 'all', label: 'All' },
    { key: 'healthy', label: 'Healthy' },
    { key: 'gtd', label: 'Game-time' },
    { key: 'out', label: 'Out' },
    { key: 'ir', label: 'IR' },
] as const
export const PLAYER_PLAYING_FILTERS = [
    { key: 'all', label: 'All' },
    { key: 'today', label: 'Playing today' },
    { key: 'not_today', label: 'Not playing' },
] as const
export const PLAYER_DRAFT_AGE_FILTERS = [
    { key: 'all', label: 'All' },
    ...[18, 19, 20, 21, 22, 23, 24, 25, 26].map(age => ({ key: String(age), label: `Before ${age}` })),
]
export const PLAYER_CLASS_FILTERS = [
    { key: 'all', label: 'All' },
    { key: 'rookies', label: 'Rookies only' },
] as const

export type PlayerSearchParams = {
    query: string
    position: string
    selectedTeams: string[]
    leagueId: string | null
    playingTeams: string[] | null
    excludedTeams: string[]
    includePlayerIds?: string[]
    excludePlayerIds?: string[]
    rookiesOnly: boolean
    health: PlayerSearchHealthFilter
    sortBy: PlayerSearchSortMode
    sortDir: PlayerSearchSortDir
    seasonYear: number | null
}

type PlayerSearchFilterState = {
    statsDays?: 7 | 15 | null
    query: string
    position: string
    selectedTeams: string[]
    playingFilter: PlayerPlayingFilter
    availabilityFilter: PlayerAvailabilityFilter
    defaultAvailability?: PlayerAvailabilityFilter
    draftAgeBefore?: number | null
    rookiesOnly: boolean
    health: PlayerSearchHealthFilter
    sortMode: PlayerSearchSortMode
    seasonYear: number | null
}

export const DEFAULT_PLAYER_SEARCH_PARAMS: PlayerSearchParams = {
    query: '',
    position: 'ALL',
    selectedTeams: [],
    leagueId: null,
    playingTeams: null,
    excludedTeams: [],
    rookiesOnly: false,
    health: 'all',
    sortBy: 'fpts',
    sortDir: 'desc',
    seasonYear: null,
}

function seasonLabel(seasonYear: number): string {
    return `${seasonYear - 1}–${String(seasonYear).slice(2)}`
}

export function playerSeasonFilterOptions(currentSeason: number): { key: string; label: string }[] {
    return [{ key: 'auto', label: 'Auto' }, ...[0, 1, 2].map((back) => ({ key: String(currentSeason - back), label: seasonLabel(currentSeason - back) }))]
}

export function playerAverageLabel(seasonYear: number | null | undefined): string {
    return seasonYear == null ? '' : `${seasonLabel(seasonYear)} avg`
}

function uniqueSorted(values?: string[]): string[] {
    if (!values || values.length === 0) return []
    if (values.length === 1) return values[0] ? [values[0]] : []
    const set = new Set<string>()
    for (let i = 0; i < values.length; i++) {
        const v = values[i]
        if (v) set.add(v)
    }
    const arr = Array.from(set)
    arr.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    return arr
}

export function availabilityPlayerScope(
    availabilityFilter: PlayerAvailabilityFilter,
    ownedMap: Map<string, OwnedEntry>,
    waiverIds: Set<string>,
    currentMemberId?: string,
): { includePlayerIds?: string[]; excludePlayerIds?: string[] } {
    switch (availabilityFilter) {
        case 'free_agents': {
            const combined: string[] = []
            for (const id of ownedMap.keys()) if (id) combined.push(id)
            for (const id of waiverIds) if (id && !ownedMap.has(id)) combined.push(id)
            combined.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
            return { excludePlayerIds: combined }
        }
        case 'waivers':
            return { includePlayerIds: uniqueSorted(Array.from(waiverIds)) }
        case 'rostered':
            return { includePlayerIds: uniqueSorted(Array.from(ownedMap.keys())) }
        case 'mine': {
            const mine: string[] = []
            for (const [playerId, entry] of ownedMap.entries()) {
                if (entry.memberId === currentMemberId && playerId) mine.push(playerId)
            }
            mine.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
            return { includePlayerIds: mine }
        }
        default:
            return {}
    }
}

export function activePlayerFilterCount(state: PlayerSearchFilterState): number {
    let count = 0
    const defaultAvailability = state.defaultAvailability ?? 'free_agents'
    if (state.position !== 'ALL') count++
    if (state.selectedTeams.length > 0) count++
    if (state.playingFilter !== 'all') count++
    if (state.availabilityFilter !== defaultAvailability) count++
    if (state.rookiesOnly) count++
    if (state.draftAgeBefore != null) count++
    if (state.health !== 'all') count++
    if (state.statsDays != null || state.seasonYear != null) count++
    return count
}

export function playerSearchParamsKey(params: PlayerSearchParams): string {
    return JSON.stringify({
        query: params.query.trim(),
        position: params.position,
        selectedTeams: uniqueSorted(params.selectedTeams),
        leagueId: params.leagueId,
        playingTeams: params.playingTeams == null ? null : uniqueSorted(params.playingTeams),
        excludedTeams: uniqueSorted(params.excludedTeams),
        includePlayerIds: params.includePlayerIds == null ? null : uniqueSorted(params.includePlayerIds),
        excludePlayerIds: uniqueSorted(params.excludePlayerIds),
        rookiesOnly: params.rookiesOnly,
        health: params.health,
        sortBy: params.sortBy,
        sortDir: params.sortDir,
        seasonYear: params.seasonYear,
    })
}
