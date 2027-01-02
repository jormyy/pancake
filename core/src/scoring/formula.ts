import { StatLine, ScoringSettings } from './types'

const POW10: readonly bigint[] = [1n, 10n, 100n, 1000n, 10000n, 100000n, 1000000n]
function pow10(n: number): bigint {
    return n < POW10.length ? POW10[n] : 10n ** BigInt(n)
}

function toCents(v: number): number {
    if (!Number.isFinite(v)) return NaN
    const scaled = v * 100
    const rounded = Math.round(scaled)
    return Math.abs(scaled - rounded) < 1e-9 && Math.abs(rounded) <= 1e7 ? rounded : NaN
}

type CompiledSettings = {
    r0: number; r1: number; r2: number; r3: number; r4: number; r5: number; r6: number
    r7: number; r8: number; r9: number; r10: number; r11: number; r12: number
    c0: number; c1: number; c2: number; c3: number; c4: number; c5: number; c6: number
    c7: number; c8: number; c9: number; c10: number; c11: number; c12: number
    valid: boolean
}

let compiledCache: WeakMap<ScoringSettings, CompiledSettings> | null = null

function compileSettings(settings: ScoringSettings): CompiledSettings {
    const r0 = settings.points ?? 0
    const r1 = settings.rebounds ?? 0
    const r2 = settings.assists ?? 0
    const r3 = settings.steals ?? 0
    const r4 = settings.blocks ?? 0
    const r5 = settings.turnovers ?? 0
    const r6 = settings.three_pointers_made ?? 0
    const r7 = settings.field_goals_made ?? 0
    const r8 = settings.field_goals_attempted ?? 0
    const r9 = settings.free_throws_made ?? 0
    const r10 = settings.free_throws_attempted ?? 0
    const r11 = settings.double_double ?? 0
    const r12 = settings.triple_double ?? 0

    let cached = compiledCache?.get(settings)
    if (
        cached &&
        cached.r0 === r0 && cached.r1 === r1 && cached.r2 === r2 && cached.r3 === r3 &&
        cached.r4 === r4 && cached.r5 === r5 && cached.r6 === r6 && cached.r7 === r7 &&
        cached.r8 === r8 && cached.r9 === r9 && cached.r10 === r10 && cached.r11 === r11 &&
        cached.r12 === r12
    ) {
        return cached
    }

    const c0 = toCents(r0), c1 = toCents(r1), c2 = toCents(r2), c3 = toCents(r3)
    const c4 = toCents(r4), c5 = toCents(r5), c6 = toCents(r6), c7 = toCents(r7)
    const c8 = toCents(r8), c9 = toCents(r9), c10 = toCents(r10), c11 = toCents(r11), c12 = toCents(r12)
    const valid = !Number.isNaN(c0 + c1 + c2 + c3 + c4 + c5 + c6 + c7 + c8 + c9 + c10 + c11 + c12)
    cached = { r0, r1, r2, r3, r4, r5, r6, r7, r8, r9, r10, r11, r12, c0, c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12, valid }
    if (!compiledCache) compiledCache = new WeakMap()
    compiledCache.set(settings, cached)
    return cached
}

function isSmallInt(v: number): boolean {
    return (v | 0) === v && v >= -1e5 && v <= 1e5
}

export function calculateFantasyPoints(
    stats: StatLine,
    settings: ScoringSettings,
): number {
    if (stats.didNotPlay) return 0

    const w = compileSettings(settings)
    if (w.valid) {
        const s0 = stats.points, s1 = stats.rebounds, s2 = stats.assists, s3 = stats.steals
        const s4 = stats.blocks, s5 = stats.turnovers, s6 = stats.threePointersMade
        const s7 = stats.fieldGoalsMade, s8 = stats.fieldGoalsAttempted
        const s9 = stats.freeThrowsMade, s10 = stats.freeThrowsAttempted
        if (
            isSmallInt(s0) && isSmallInt(s1) && isSmallInt(s2) && isSmallInt(s3) &&
            isSmallInt(s4) && isSmallInt(s5) && isSmallInt(s6) && isSmallInt(s7) &&
            isSmallInt(s8) && isSmallInt(s9) && isSmallInt(s10)
        ) {
            const cents =
                s0 * w.c0 + s1 * w.c1 + s2 * w.c2 + s3 * w.c3 +
                s4 * w.c4 + s5 * w.c5 + s6 * w.c6 + s7 * w.c7 +
                s8 * w.c8 + s9 * w.c9 + s10 * w.c10 +
                (stats.doubleDouble ? w.c11 : 0) + (stats.tripleDouble ? w.c12 : 0)
            return cents === 0 ? 0 : cents / 100
        }
    }

    return calculateFantasyPointsExact(stats, settings)
}

function calculateFantasyPointsExact(
    stats: StatLine,
    settings: ScoringSettings,
): number {
    const terms: [number, number | undefined][] = [
        [stats.points, settings.points], [stats.rebounds, settings.rebounds],
        [stats.assists, settings.assists], [stats.steals, settings.steals],
        [stats.blocks, settings.blocks], [stats.turnovers, settings.turnovers],
        [stats.threePointersMade, settings.three_pointers_made],
        [stats.fieldGoalsMade, settings.field_goals_made], [stats.fieldGoalsAttempted, settings.field_goals_attempted],
        [stats.freeThrowsMade, settings.free_throws_made], [stats.freeThrowsAttempted, settings.free_throws_attempted],
        [stats.doubleDouble ? 1 : 0, settings.double_double], [stats.tripleDouble ? 1 : 0, settings.triple_double],
    ]
    const products: [bigint, number][] = []
    let scale = 2
    for (let i = 0; i < terms.length; i++) {
        const amount = terms[i][0]
        const weight = terms[i][1] ?? 0
        if (!Number.isFinite(amount) || !Number.isFinite(weight)) return NaN
        if (!amount || !weight) continue
        const [left, leftScale] = decimalValue(amount)
        const [right, rightScale] = decimalValue(weight)
        const digits = leftScale + rightScale
        if (digits > scale) scale = digits
        products.push([left * right, digits])
    }
    let total = 0n
    for (let i = 0; i < products.length; i++) {
        total += products[i][0] * pow10(scale - products[i][1])
    }
    const divisor = pow10(scale - 2)
    const sign = total < 0n ? -1n : 1n
    return Number(sign * ((total * sign + divisor / 2n) / divisor)) / 100
}

let decimalCache: Map<number, [bigint, number]> | null = null

function decimalValue(value: number): [bigint, number] {
    if (!decimalCache) decimalCache = new Map()
    const cached = decimalCache.get(value)
    if (cached) return cached
    const [coefficient, exponent = '0'] = value.toString().split('e')
    const parsed: [bigint, number] = [BigInt(coefficient.replace('.', '')), (coefficient.split('.')[1]?.length ?? 0) - Number(exponent)]
    if (decimalCache.size >= 4096) decimalCache.clear()
    decimalCache.set(value, parsed)
    return parsed
}

export function roundFantasyPoints(value: number): number {
    if (value === 0) return 0
    const abs = value < 0 ? -value : value
    // Past a million, value * 100 is off by more than the margin that sends half cents to the exact path.
    if (abs < 1e6) {
        const scaled = abs * 100
        const rounded = Math.round(scaled)
        const diff = Math.abs(scaled - rounded)
        if (Math.abs(diff - 0.5) > 1e-7) {
            return (value < 0 ? -1 : 1) * (rounded / 100)
        }
    }
    const sign = Math.sign(value) || 1
    const [coefficient, exponent = '0'] = abs.toString().split('e')
    const shifted = Number(`${coefficient}e${Number(exponent) + 2}`)
    return sign * Number(`${Math.round(shifted)}e-2`)
}

export function snakeToStatLine(row: Record<string, unknown>): StatLine {
    return {
        points: (row.points as number) ?? 0,
        rebounds: (row.rebounds as number) ?? 0,
        assists: (row.assists as number) ?? 0,
        steals: (row.steals as number) ?? 0,
        blocks: (row.blocks as number) ?? 0,
        turnovers: (row.turnovers as number) ?? 0,
        threePointersMade: (row.three_pointers_made as number) ?? 0,
        fieldGoalsMade: (row.field_goals_made as number) ?? 0,
        fieldGoalsAttempted: (row.field_goals_attempted as number) ?? 0,
        freeThrowsMade: (row.free_throws_made as number) ?? 0,
        freeThrowsAttempted: (row.free_throws_attempted as number) ?? 0,
        doubleDouble: (row.double_double as boolean) ?? false,
        tripleDouble: (row.triple_double as boolean) ?? false,
        didNotPlay: (row.did_not_play as boolean) ?? false,
    }
}
