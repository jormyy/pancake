import { formatStat } from '@/lib/format-points'
import type { PlayerRow } from '@/lib/players'

export type CompareMetric = {
    key: string
    label: string
    title: string
    kind: 'average' | 'count' | 'rank'
    better: 'higher' | 'lower'
    value: (p: PlayerRow) => number | null | undefined
}

export const COMPARE_METRICS: readonly CompareMetric[] = [
    {
        key: 'FP',
        label: 'FP',
        title: 'Fantasy points',
        kind: 'average',
        better: 'higher',
        value: (p) => p.avg_fantasy_points,
    },
    {
        key: 'MIN',
        label: 'MIN',
        title: 'Minutes',
        kind: 'average',
        better: 'higher',
        value: (p) => p.avg_minutes_played,
    },
    {
        key: 'PTS',
        label: 'PTS',
        title: 'Points',
        kind: 'average',
        better: 'higher',
        value: (p) => p.avg_points,
    },
    {
        key: 'REB',
        label: 'REB',
        title: 'Rebounds',
        kind: 'average',
        better: 'higher',
        value: (p) => p.avg_rebounds,
    },
    {
        key: 'AST',
        label: 'AST',
        title: 'Assists',
        kind: 'average',
        better: 'higher',
        value: (p) => p.avg_assists,
    },
    {
        key: 'STL',
        label: 'STL',
        title: 'Steals',
        kind: 'average',
        better: 'higher',
        value: (p) => p.avg_steals,
    },
    {
        key: 'BLK',
        label: 'BLK',
        title: 'Blocks',
        kind: 'average',
        better: 'higher',
        value: (p) => p.avg_blocks,
    },
    {
        key: '3PM',
        label: '3PM',
        title: 'Three-pointers made',
        kind: 'average',
        better: 'higher',
        value: (p) => p.avg_three_pointers_made,
    },
    {
        key: 'TO',
        label: 'TO',
        title: 'Turnovers',
        kind: 'average',
        better: 'lower',
        value: (p) => p.avg_turnovers,
    },
    {
        key: 'GP',
        label: 'GP',
        title: 'Games played',
        kind: 'count',
        better: 'higher',
        value: (p) => p.games_played,
    },
    {
        key: 'dynasty_rank',
        label: 'Dynasty rank',
        title: 'Dynasty rank',
        kind: 'rank',
        better: 'lower',
        value: (p) => p.dynasty_rank,
    },
]

function missing(value: number | null | undefined): value is null | undefined {
    return value == null || !Number.isFinite(value)
}

function displayedNumber(metric: CompareMetric, value: number): number {
    return metric.kind === 'average' ? Math.round(value * 10) / 10 : Math.round(value)
}

export function formatCompareValue(
    metric: CompareMetric,
    value: number | null | undefined,
): string {
    if (missing(value)) return '—'
    if (metric.kind === 'average') return formatStat(value)
    if (metric.kind === 'count') return String(Math.round(value))
    return `#${Math.round(value)}`
}

export function compareLeader(
    metric: CompareMetric,
    a: number | null | undefined,
    b: number | null | undefined,
): 'a' | 'b' | 'tie' | null {
    if (missing(a) || missing(b)) return null
    const left = displayedNumber(metric, a)
    const right = displayedNumber(metric, b)
    if (left === right) return 'tie'
    const aLeads = metric.better === 'higher' ? left > right : left < right
    return aLeads ? 'a' : 'b'
}
