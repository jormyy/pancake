function formatOneDecimal(value: number): string {
    if (!Number.isFinite(value) || value <= -1_000_000 || value >= 1_000_000) return value.toFixed(1)
    const scaled = Math.round(value * 10)
    if (scaled === 0) return '0.0'
    const neg = scaled < 0
    const abs = neg ? -scaled : scaled
    const whole = (abs / 10) | 0
    return (neg ? '-' : '') + whole + '.' + (abs - whole * 10)
}

export function formatPoints(value: number | null | undefined): string {
    return value == null ? '—' : String(Math.round(value) || 0)
}

export function formatAvgPoints(value: number | null | undefined): string {
    return value == null ? '—' : formatOneDecimal(value)
}

export function formatStat(value: number | null | undefined): string {
    return value == null ? '—' : formatOneDecimal(value)
}
