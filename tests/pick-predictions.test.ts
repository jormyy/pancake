import { describe, expect, it } from 'vitest'
import { pickAgeFactor, predictedPickValue, predictPickFinishes, projectedPickStrength } from '../supabase/functions/_shared/pickPredictions'
import { buildPickPredictions } from '../supabase/functions/_shared/pickPredictionWork'

const teams = [
  { id: 'a', wins: 1, ties: 0, players: [{ value: 100 * (8 + Math.log(3)) / (8 - Math.log(3)), age: 27 }] },
  { id: 'b', wins: 0, ties: 0, players: [{ value: 100, age: 27 }] },
]
const games = [{ home: 'a', away: 'b' }]

describe('closed-form pick predictions', () => {
  it('matches the hand calculation with a three-to-one win probability', () => {
    const result = predictPickFinishes(teams, games)
    expect(result[0].expectedWins).toBeCloseTo(1.75, 12)
    expect(result[1].expectedWins).toBeCloseTo(0.25, 12)
    expect(result[0].variance).toBeCloseTo(0.1875, 12)
    expect(result[0].odds.early).toBeCloseTo(0.00475015227808151, 6)
    expect(result[0].odds.late).toBeCloseTo(0.8080126664257654, 6)
    expect(result[0].odds.late).toBeGreaterThan(0.8)
    expect(result[1].odds.early).toBeGreaterThan(0.8)
  })

  it('gives the strongest roster late odds and the weakest roster early odds before any results', () => {
    const league = Array.from({ length: 12 }, (_, index) => ({ id: String(index), wins: 0, ties: 0,
      players: [{ value: index === 0 ? 800 : index === 11 ? 50 : 300, age: 27 }] }))
    const schedule = league.flatMap((home, index) => league.slice(index + 1).map(away => ({ home: home.id, away: away.id })))
    const result = predictPickFinishes(league, schedule)
    expect(result[0].odds.late).toBeGreaterThan(0.9)
    expect(result[11].odds.early).toBeGreaterThan(0.9)
  })

  it('bounds every blend and makes distant picks lean toward the middle', () => {
    for (const years of [0, 1, 2, 5]) {
      for (const result of predictPickFinishes(teams, games, years)) {
        expect(result.odds.early + result.odds.mid + result.odds.late).toBeCloseTo(1, 12)
        const value = predictedPickValue(result.odds, { early: 700, mid: 500, late: 300 })
        expect(value).toBeGreaterThanOrEqual(300)
        expect(value).toBeLessThanOrEqual(700)
        if (years === 5) expect(result.odds.mid).toBeGreaterThan(0.9)
      }
    }
    expect(predictPickFinishes(teams, games)).toEqual(predictPickFinishes(teams, games))
  })

  it('uses roster depth and age without random draws', () => {
    expect(projectedPickStrength(Array.from({ length: 20 }, () => ({ value: 100, age: 27 })))).toBe(1300)
    expect(pickAgeFactor(24)).toBeGreaterThan(pickAgeFactor(18))
    expect(pickAgeFactor(27)).toBeGreaterThan(pickAgeFactor(24))
    expect(pickAgeFactor(35)).toBeLessThan(pickAgeFactor(29))
    expect(predictPickFinishes([], [])).toEqual([])
    expect(() => predictedPickValue({ early: 1, mid: 1, late: 0 }, { early: 700, mid: 500, late: 300 })).toThrow('sum to one')
  })
})

// The chosen design values picks from the daily slot odds: each slot's chance is split across the early, middle
// and late thirds by how much of the slot falls in each third. Bands are a live league's 2027 first-round values.
// The season-finish model is retired, so a pick with neither a set slot nor odds for its league has no price.
describe('pick values from projected slot odds', () => {
  const bands = { early: 750.1, mid: 496.7, late: 391.4 }
  const slotProjectedAt = '2026-12-17T10:00:00.123456+00:00'
  const input = (pick: { slot: number | null; slotOdds: number[] | null }) => ({ leagueId: 'league', seasonYear: 2027, readAt: slotProjectedAt,
    sourceVersion: 'source', teamCount: 10, membership: 'ten-members', futurePickYears: 3, previousStandings: false,
    picks: [{ id: 'pick', draftYear: 2027, round: 1, slotProjectedAt, bands, ...pick }] })
  const onSlot = (slot: number) => Array.from({ length: 10 }, (_, index) => Number(index === slot - 1))

  it('prices a pick sure to land fourth of ten as one third early and two thirds middle', () => {
    const [row] = buildPickPredictions(input({ slot: null, slotOdds: onSlot(4) }))
    expect(row.odds.early).toBeCloseTo(1 / 3, 12)
    expect(row.odds.mid).toBeCloseTo(2 / 3, 12)
    expect(row.odds.late).toBe(0)
    expect(row.value).toBeCloseTo(750.1 / 3 + 496.7 * 2 / 3, 9)
    expect(row.details).toEqual({ expectedSlot: 4, years: 0, model: 'slot-sim-v1' })
  })

  it('prices a pick split between first and last as half early and half late', () => {
    const [row] = buildPickPredictions(input({ slot: null, slotOdds: onSlot(1).map((odds, index) => index === 9 ? 0.5 : odds / 2) }))
    expect(row.odds).toEqual({ early: 0.5, mid: 0, late: 0.5 })
    expect(row.value).toBeCloseTo((750.1 + 391.4) / 2, 9)
    expect(row.details.expectedSlot).toBeCloseTo(5.5, 12)
  })

  it('prices a pick at its set draft slot once the order is known', () => {
    const [row] = buildPickPredictions(input({ slot: 9, slotOdds: onSlot(2) }))
    expect(row.odds).toEqual({ early: 0, mid: 0, late: 1 })
    expect(row.value).toBe(391.4)
    expect(row.details).toEqual({ expectedSlot: 9, years: 0, model: 'slot-sim-v1' })
  })

  // A save skips a pick whose slot or odds changed after this read, so each row carries what it read.
  it('names the slot and the slot odds revision each price was read from', () => {
    const [row] = buildPickPredictions(input({ slot: 9, slotOdds: onSlot(2) }))
    expect([row.slot, row.slotProjectedAt]).toEqual([9, slotProjectedAt])
  })

  it('leaves a pick with no set slot and no slot odds unpriced', () => {
    expect(buildPickPredictions(input({ slot: null, slotOdds: null }))).toEqual([])
  })

  it('leaves a pick unpriced when its odds were made for another number of teams', () => {
    expect(buildPickPredictions(input({ slot: null, slotOdds: onSlot(4).slice(0, 8) }))).toEqual([])
  })
})
