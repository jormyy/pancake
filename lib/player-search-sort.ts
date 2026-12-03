export type PlayerSearchSortMode = 'dynasty' | 'age' | 'fpts' | 'min' | 'pts' | 'reb' | 'ast' | 'stl' | 'blk' | 'tpm' | 'to' | 'gp'
export type PlayerSearchSortDir = 'asc' | 'desc'

export const PLAYER_SEARCH_SORT_OPTIONS: { key: PlayerSearchSortMode; label: string }[] = [
    { key: 'fpts', label: 'Fantasy Pts' },
    { key: 'dynasty', label: 'Dynasty rank' },
    { key: 'age', label: 'Age' },
    { key: 'min', label: 'Minutes' },
    { key: 'pts', label: 'Points' },
    { key: 'reb', label: 'Rebounds' },
    { key: 'ast', label: 'Assists' },
    { key: 'stl', label: 'Steals' },
    { key: 'blk', label: 'Blocks' },
    { key: 'tpm', label: '3-Pointers' },
    { key: 'to', label: 'Turnovers' },
    { key: 'gp', label: 'Games Played' },
]

export function defaultPlayerSortDir(mode: PlayerSearchSortMode): PlayerSearchSortDir {
    return mode === 'age' ? 'asc' : 'desc'
}

export function playerSortDirLabel(mode: PlayerSearchSortMode, dir: PlayerSearchSortDir): string {
    if (mode === 'dynasty') return 'Best rank first'
    if (mode === 'age') return dir === 'asc' ? 'Youngest first ↑' : 'Oldest first ↓'
    return dir === 'asc' ? 'Lowest first ↑' : 'Highest first ↓'
}

export const STAT_COLUMN_SORT: Record<string, PlayerSearchSortMode> = {
    FP: 'fpts',
    MIN: 'min',
    PTS: 'pts',
    REB: 'reb',
    AST: 'ast',
    STL: 'stl',
    BLK: 'blk',
    '3PM': 'tpm',
    TO: 'to',
    GP: 'gp',
}

export type PlayerSortPreference = { mode: PlayerSearchSortMode; dir: PlayerSearchSortDir }
const preferenceKey = 'pancake-player-sort-v1'
let preference: PlayerSortPreference = { mode: 'fpts', dir: 'desc' }

export function readPlayerSort(): PlayerSortPreference {
    try {
        const value = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null') as PlayerSortPreference | null
        if (value && PLAYER_SEARCH_SORT_OPTIONS.some(option => option.key === value.mode) && (value.dir === 'asc' || value.dir === 'desc')) preference = value
    } catch {}
    return preference
}

export function savePlayerSort(value: PlayerSortPreference): void {
    preference = value
    try { localStorage.setItem(preferenceKey, JSON.stringify(value)) } catch {}
}

export function compareDynastyPlayers(a: { id: string; display_name: string; dynasty_rank?: number | null; avg_fantasy_points?: number | null }, b: typeof a): number {
    const ar = a.dynasty_rank
    const br = b.dynasty_rank
    if (ar != null) {
        if (br == null) return -1
        if (ar !== br) return ar - br
    } else if (br != null) {
        return 1
    } else {
        const aa = a.avg_fantasy_points
        const ba = b.avg_fantasy_points
        if (aa != null && ba != null) {
            if (ba !== aa) return ba - aa
        } else if (ba != null) return 1
        else if (aa != null) return -1
    }
    return a.display_name === b.display_name ? a.id.localeCompare(b.id) : a.display_name.localeCompare(b.display_name)
}
