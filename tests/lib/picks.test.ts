import { expect, it } from 'vitest'
import { draftYearForSeason, lastFutureDraftYear, leagueSeasonYear, pickLabel, pickSlot, pickSpokenLabel, storedDraftYear } from '@/lib/picks'

it('labels picks with their stored draft year', () => {
    expect(pickLabel(storedDraftYear(2028), 1)).toBe('2028 Round 1')
})

it('places the rookie draft before a league season in the June that ends the prior season', () => {
    expect(pickLabel(draftYearForSeason(leagueSeasonYear(2028)), 2)).toBe('2027 Round 2')
})

it('ends the tradeable window at the last future draft year', () => {
    expect(lastFutureDraftYear(leagueSeasonYear(2027), 5)).toBe(2031)
})

// The ask: each pick shows where it is projected to land, and the real slot once the draft order sets it.
it('marks a projected slot proj. and reads the draft order slot without it', () => {
    expect(pickSlot({ round: 1, projectedSlot: 3 })).toEqual({ text: '(proj.\u00a01.03)', spoken: 'projected pick 3 of round 1' })
    expect(pickSlot({ round: 2, projectedSlot: 3, draftSlot: 10 })).toEqual({ text: '(2.10)', spoken: 'pick 10 of round 2' })
    expect(pickSpokenLabel({ seasonYear: storedDraftYear(2027), round: 1, projectedSlot: 1 })).toBe('2027 Round 1 (projected pick 1 of round 1)')
})

it('shows no slot for a pick with neither a projection nor a draft order', () => {
    expect(pickSlot({ round: 1, projectedSlot: null, draftSlot: null })).toBeNull()
    expect(pickSpokenLabel({ seasonYear: storedDraftYear(2028), round: 1 })).toBe('2028 Round 1')
})
