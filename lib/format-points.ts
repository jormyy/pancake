export function formatPoints(value: number | null | undefined): string {
    return value == null ? '—' : String(Math.round(value) || 0)
}

export function formatAvgPoints(value: number | null | undefined): string {
    return value == null ? '—' : value.toFixed(1)
}

export function formatStat(value: number | null | undefined): string {
    return value == null ? '—' : value.toFixed(1)
}
