import { describe, expect, it } from 'vitest'
import {
    COMPARE_METRICS,
    compareLeader,
    formatCompareValue,
    type CompareMetric,
} from '@/lib/player-compare'

function metric(key: string): CompareMetric {
    const found = COMPARE_METRICS.find((entry) => entry.key === key)
    if (!found) throw new Error(`Missing compare metric ${key}`)
    return found
}

describe('formatCompareValue', () => {
    it('shows missing values as an em dash instead of zero', () => {
        expect(formatCompareValue(metric('FP'), null)).toBe('—')
        expect(formatCompareValue(metric('FP'), undefined)).toBe('—')
        expect(formatCompareValue(metric('GP'), null)).toBe('—')
        expect(formatCompareValue(metric('dynasty_rank'), null)).toBe('—')
    })

    it('keeps averages at one decimal and never turns zero into missing', () => {
        expect(formatCompareValue(metric('FP'), 0)).toBe('0.0')
        expect(formatCompareValue(metric('FP'), 0.04)).toBe('0.0')
        expect(formatCompareValue(metric('FP'), 12.34)).toBe('12.3')
        expect(formatCompareValue(metric('MIN'), 31.95)).toBe('32.0')
    })

    it('renders counts as whole numbers without a decimal', () => {
        expect(formatCompareValue(metric('GP'), 0)).toBe('0')
        expect(formatCompareValue(metric('GP'), 12)).toBe('12')
        expect(formatCompareValue(metric('GP'), 12.4)).toBe('12')
    })

    it('prefixes ranks with a hash', () => {
        expect(formatCompareValue(metric('dynasty_rank'), 0)).toBe('#0')
        expect(formatCompareValue(metric('dynasty_rank'), 7)).toBe('#7')
    })
})

describe('compareLeader', () => {
    it('picks the higher average', () => {
        expect(compareLeader(metric('FP'), 24.3, 19.8)).toBe('a')
        expect(compareLeader(metric('FP'), 19.8, 24.3)).toBe('b')
    })

    it('picks the lower value for turnovers', () => {
        expect(compareLeader(metric('TO'), 1.2, 2.4)).toBe('a')
        expect(compareLeader(metric('TO'), 2.4, 1.2)).toBe('b')
    })

    it('picks the lower value for dynasty rank', () => {
        expect(compareLeader(metric('dynasty_rank'), 5, 2)).toBe('b')
        expect(compareLeader(metric('dynasty_rank'), 2, 5)).toBe('a')
    })

    it('ties values that are equal at the displayed precision', () => {
        expect(compareLeader(metric('FP'), 12.04, 12.01)).toBe('tie')
        expect(compareLeader(metric('FP'), 12.349, 12.341)).toBe('tie')
        expect(compareLeader(metric('GP'), 3.2, 3.4)).toBe('tie')
    })

    it('returns null when either side is missing', () => {
        expect(compareLeader(metric('FP'), null, 19.8)).toBeNull()
        expect(compareLeader(metric('FP'), 19.8, undefined)).toBeNull()
        expect(compareLeader(metric('FP'), null, null)).toBeNull()
    })
})

describe('COMPARE_METRICS', () => {
    it('matches the Players table order, labels and titles', () => {
        expect(COMPARE_METRICS.map((entry) => entry.label)).toEqual([
            'FP',
            'MIN',
            'PTS',
            'REB',
            'AST',
            'STL',
            'BLK',
            '3PM',
            'TO',
            'GP',
            'Dynasty rank',
        ])
        expect(COMPARE_METRICS.map((entry) => entry.title)).toEqual([
            'Fantasy points',
            'Minutes',
            'Points',
            'Rebounds',
            'Assists',
            'Steals',
            'Blocks',
            'Three-pointers made',
            'Turnovers',
            'Games played',
            'Dynasty rank',
        ])
    })

    it('marks lower as better only for turnovers and dynasty rank', () => {
        expect(
            COMPARE_METRICS.filter((entry) => entry.better === 'lower').map((entry) => entry.key),
        ).toEqual(['TO', 'dynasty_rank'])
        expect(metric('GP').kind).toBe('count')
        expect(metric('dynasty_rank').kind).toBe('rank')
    })
})
