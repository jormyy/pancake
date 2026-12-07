import { describe, expect, it, vi } from 'vitest'
import {
    playerEligiblePositions,
    playerBirthdayAge,
    playerIsBirthdayToday,
    playerSeasonContextText,
} from '@/lib/player-context'

vi.mock('@/lib/format', () => ({
    formatAvgPoints: (value: number | null | undefined) => value == null ? '-' : value.toFixed(1),
    formatPoints: (value: number | null | undefined) => value == null ? '-' : String(Math.round(value)),
    formatStat: (value: number | null | undefined) => value == null ? '-' : value.toFixed(1),
}))

describe('player context helpers', () => {
    it('prefers eligible positions and falls back to the primary position', () => {
        expect(playerEligiblePositions({ position: 'G', eligiblePositions: ['PG', 'SG'] })).toEqual(['PG', 'SG'])
        expect(playerEligiblePositions({ position: 'C', eligiblePositions: [] })).toEqual(['C'])
        expect(playerEligiblePositions({ position: null, eligiblePositions: null })).toEqual([])
    })

    it('combines fantasy points and minutes without veteran year labels', () => {
        expect(playerSeasonContextText({
            avgFantasyPoints: 42.345,
            avgMinutesPlayed: 31,
            yearsExp: 3,
        })).toBe('42.3 FP · 31.0 mins')
    })

    it('tells missing stats apart from true zeros', () => {
        expect(playerSeasonContextText({ avgFantasyPoints: 0, avgMinutesPlayed: 0, yearsExp: 5 })).toBe('0.0 FP · 0.0 mins')
        expect(playerSeasonContextText({ avgFantasyPoints: 0, avgMinutesPlayed: null, yearsExp: 0 })).toBe('0.0 FP · - mins')
        expect(playerSeasonContextText({ avgFantasyPoints: null, avgMinutesPlayed: null, yearsExp: null })).toBe('No stats yet')
    })

    it('uses the Los Angeles calendar date for birthdays and includes Leap Day in non-leap years', () => {
        expect(playerIsBirthdayToday('2000-02-29', new Date('2026-02-28T20:00:00Z'))).toBe(true)
        expect(playerIsBirthdayToday('2000-02-29', new Date('2026-03-01T08:00:00Z'))).toBe(false)
        expect(playerIsBirthdayToday('2000-02-28', new Date('2026-02-28T23:30:00Z'))).toBe(true)
        expect(playerIsBirthdayToday('2000-02-28', new Date('2026-03-01T08:30:00Z'))).toBe(false)
    })

    it('returns the new age only on the birthday', () => {
        expect(playerBirthdayAge('1999-12-07', new Date('2026-12-07T18:00:00Z'))).toBe(27)
        expect(playerBirthdayAge('1999-12-07', new Date('2026-12-08T18:00:00Z'))).toBeNull()
        expect(playerBirthdayAge('2000-02-29', new Date('2026-02-28T20:00:00Z'))).toBe(26)
        expect(playerBirthdayAge('2000-02-29', new Date('2028-02-29T20:00:00Z'))).toBe(28)
    })
})
