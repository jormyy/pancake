import assert from 'node:assert/strict'
import { chooseAutoSetAssignments } from './assignments.ts'
import { LINEUP_SLOT_ALLOWED_POSITIONS } from '../_shared/lineupSlots.ts'

const early = '2026-11-04T00:00:00Z'
const late = '2026-11-04T03:00:00Z'
const player = (playerId: string, eligiblePositions: string[], projected: number, gameTime: string | null = early) => ({
  playerId, eligiblePositions, projected, gameTime, avoidInLineup: false, hasGame: true,
})
const assignment = (playerId: string, slotType: string) => ({ playerId, slotType })
const solve = (slots: string[], players: ReturnType<typeof player>[], stored: ReturnType<typeof assignment>[] = []) =>
  chooseAutoSetAssignments(slots, players, p => p.hasGame, stored)

for (const position of ['G', 'F']) {
  Deno.test(`${position}-only players can fill exactly their shared starting slots`, () => {
    const roster = [player('only', [position], 30)]
    for (const [slot, allowed] of Object.entries(LINEUP_SLOT_ALLOWED_POSITIONS)) {
      if (slot === 'BE') continue
      const eligible = allowed.some(value => value === position)
      assert.deepEqual(solve([slot], roster), eligible ? [assignment('only', slot)] : [], slot)
    }
  })
}

Deno.test('early tipoffs leave UTIL available even when stored slots favor the reverse', () => {
  const players = [player('a-late', ['PG'], 30, late), player('z-early', ['PG'], 40)]
  const stored = [assignment('a-late', 'PG'), assignment('z-early', 'UTIL')]
  assert.deepEqual(solve(['PG', 'UTIL'], players, stored), [assignment('a-late', 'UTIL'), assignment('z-early', 'PG')])
})

Deno.test('an early multi-position player preserves the slots needed by later bench alternatives', () => {
  const players = [player('early-flex', ['PG', 'SF'], 50), player('late-flex', ['PG', 'SF'], 40, late), player('bench', ['PG'], 10, late)]
  const result = solve(['PG', 'SF'], players, [assignment('early-flex', 'PG'), assignment('late-flex', 'SF')])
  assert.deepEqual(result, [assignment('early-flex', 'SF'), assignment('late-flex', 'PG')])
  const remaining = players.filter(p => p.playerId !== 'early-flex' && p.playerId !== 'late-flex')
  assert.deepEqual(solve(['PG'], remaining), [assignment('bench', 'PG')])
})

Deno.test('global matching preserves higher scoring lineups across multi-position conflicts', () => {
  const players = [player('flex', ['PG', 'SF'], 50), player('guard', ['PG'], 40, late), player('forward', ['SF'], 5, late)]
  assert.deepEqual(solve(['PG', 'SF'], players), [assignment('flex', 'SF'), assignment('guard', 'PG')])
})

Deno.test('later unknown tipoffs preserve flexible slots and input permutations remain deterministic', () => {
  const players = [player('a-tbd', ['PG'], 30, null), player('z-early', ['PG'], 40)]
  const result = [assignment('a-tbd', 'UTIL'), assignment('z-early', 'PG')]
  for (const roster of [players, [...players].reverse()]) {
    for (const slots of [['PG', 'UTIL'], ['UTIL', 'PG']]) {
      assert.deepEqual(solve(slots, roster), result)
      assert.deepEqual(solve(slots, roster, result), result)
    }
  }
})

Deno.test('simultaneous tipoffs preserve existing assignments', () => {
  const players = [player('a', ['PG'], 30), player('b', ['PG'], 40)]
  const stored = [assignment('a', 'UTIL'), assignment('b', 'PG')]
  assert.deepEqual(solve(['PG', 'UTIL'], players, stored), stored)
})

Deno.test('playing projections outrank flexibility, names, inactive status and no-game fallbacks', () => {
  const dunn = player('dunn-fixture', ['PG'], 15)
  const harden = player('harden-fixture', ['PG'], 35, late)
  assert.deepEqual(solve(['PG'], [dunn, harden]), [assignment('harden-fixture', 'PG')])
  dunn.projected = 40
  assert.deepEqual(solve(['PG'], [dunn, harden]), [assignment('dunn-fixture', 'PG')])
  dunn.avoidInLineup = true
  assert.deepEqual(solve(['PG'], [dunn, harden]), [assignment('harden-fixture', 'PG')])
  harden.hasGame = false
  assert.equal(solve(['PG'], [harden]).length, 1)
  assert.equal(solve(['PG'], [dunn]).length, 1)
})

Deno.test('the solver matches exhaustive primary and future-option objectives across 200 conflicting rosters', () => {
  let seed = 291
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296
  const positions = LINEUP_SLOT_ALLOWED_POSITIONS.UTIL
  const times = [early, '2026-11-04T01:00:00Z', late, null]
  const slots = ['PG', 'G', 'F', 'UTIL']
  const allowed = (slot: string, p: ReturnType<typeof player>) =>
    (LINEUP_SLOT_ALLOWED_POSITIONS[slot as keyof typeof LINEUP_SLOT_ALLOWED_POSITIONS] as readonly string[])
      .some(position => p.eligiblePositions.includes(position))
  const compare = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]
    return 0
  }
  for (let trial = 0; trial < 200; trial++) {
    const roster = Array.from({ length: 6 }, (_, i) => ({
      ...player(String(i), positions.filter(() => random() < 0.4), Math.floor(random() * 25) - 5, times[Math.floor(random() * times.length)]),
      hasGame: random() < 0.8, avoidInLineup: random() < 0.2,
    }))
    const tip = (p: ReturnType<typeof player>) => p.hasGame && p.gameTime ? Date.parse(p.gameTime) : Infinity
    const cutoffs = [...new Set(roster.map(tip).filter(Number.isFinite))].sort((a, b) => a - b)
      .filter(time => roster.some(p => p.hasGame && !p.avoidInLineup && tip(p) > time))
    const score = (entries: ReturnType<typeof assignment>[]) => {
      const playing = entries.map(entry => roster.find(p => p.playerId === entry.playerId)!)
        .filter(p => p.hasGame && !p.avoidInLineup)
      return [entries.length, playing.reduce((sum, p) => sum + p.projected, 0), playing.length,
        ...cutoffs.flatMap(time => {
          const locked = entries.filter(entry => tip(roster.find(p => p.playerId === entry.playerId)!) <= time)
          const future = roster.filter(p => p.hasGame && !p.avoidInLineup && tip(p) > time)
          return [-locked.reduce((sum, entry) => sum + future.filter(p => allowed(entry.slotType, p)).length, 0),
            -locked.reduce((sum, entry) => sum + LINEUP_SLOT_ALLOWED_POSITIONS[entry.slotType as keyof typeof LINEUP_SLOT_ALLOWED_POSITIONS].length, 0)]
        })]
    }
    let optimum = score([])
    const search = (index: number, entries: ReturnType<typeof assignment>[]) => {
      if (index === slots.length) {
        const value = score(entries)
        if (compare(value, optimum) > 0) optimum = value
        return
      }
      search(index + 1, entries)
      for (const p of roster) {
        if (entries.some(entry => entry.playerId === p.playerId) || !allowed(slots[index], p)) continue
        search(index + 1, [...entries, assignment(p.playerId, slots[index])])
      }
    }
    search(0, [])
    const result = solve(slots, roster)
    assert.deepEqual(score(result), optimum, `trial ${trial}`)
    assert.equal(new Set(result.map(entry => entry.playerId)).size, result.length)
    for (const entry of result) assert(allowed(entry.slotType, roster.find(p => p.playerId === entry.playerId)!))
    assert.deepEqual(solve([...slots].reverse(), [...roster].reverse()), result)
    assert.deepEqual(solve(slots, roster, result), result)
  }
})

Deno.test('2-decimal projections preserve tipoff flexibility, starter retention, healthy starters, and idempotency', () => {
  // Regression for IEEE-754 Float64 drift in chooseAutoSetAssignments breaking exact-zero tie-break checks.
  const flexRoster = [
    { ...player('p0', ['PF', 'C'], 31.29, early), avoidInLineup: true },
    player('p1', ['PG'], 0, late),
    { ...player('p2', ['PF'], 0, null), hasGame: false },
    player('p3', ['SG'], 37.84, early),
    player('p4', ['PG', 'SG'], 15.31, early),
  ]
  const flexStored = [assignment('p0', 'UTIL'), assignment('p1', 'PG')]
  const flexResult = solve(['PG', 'SG', 'UTIL'], flexRoster, flexStored)
  assert.deepEqual(flexResult, [assignment('p1', 'UTIL'), assignment('p3', 'SG'), assignment('p4', 'PG')])
  assert.deepEqual(solve(['PG', 'SG', 'UTIL'], flexRoster, flexResult), flexResult)

  const retentionRoster = [
    player('p0', ['PG'], 35.2, late),
    { ...player('p1', ['SG'], 31.46, null), hasGame: false },
    player('p2', ['SG'], 15.88, late),
    { ...player('p3', ['PF', 'C'], 36.3, early), avoidInLineup: true },
    player('p4', ['PG', 'SG'], 15.77, late),
  ]
  const retentionStored = [assignment('p0', 'UTIL'), assignment('p1', 'PG')]
  const retentionResult = solve(['PG', 'SG', 'UTIL'], retentionRoster, retentionStored)
  assert.deepEqual(retentionResult, [assignment('p0', 'UTIL'), assignment('p2', 'SG'), assignment('p4', 'PG')])
  assert.deepEqual(solve(['PG', 'SG', 'UTIL'], retentionRoster, retentionResult), retentionResult)

  const healthyRoster = [
    { ...player('p0', ['PG', 'SG'], 16.25, late), avoidInLineup: true },
    player('p1', ['PG', 'SG'], 15.01, late),
    player('p2', ['PG', 'SG'], 31.21, late),
    { ...player('p3', ['PF'], 16.27, late), avoidInLineup: true },
    player('p4', ['PF'], 0, late),
  ]
  const healthyStored = [assignment('p0', 'UTIL'), assignment('p1', 'PG')]
  const healthyResult = solve(['PG', 'SG', 'UTIL'], healthyRoster, healthyStored)
  assert.deepEqual(healthyResult, [assignment('p1', 'PG'), assignment('p2', 'SG'), assignment('p4', 'UTIL')])
  assert.deepEqual(solve(['PG', 'SG', 'UTIL'], healthyRoster, healthyResult), healthyResult)
})

Deno.test('repeating-decimal projections and non-finite or extreme values preserve lexicographic tie-breaking', () => {
  const repeatingRoster = [
    player('early-sg', ['SG'], 100 / 3, early),
    player('early-g', ['PG', 'SG'], 54 / 7, early),
    player('late-pg', ['PG'], 35 / 3, late),
  ]
  const repeatingResult = solve(['PG', 'SG', 'UTIL'], repeatingRoster, [assignment('late-pg', 'PG')])
  assert.deepEqual(repeatingResult, [
    assignment('early-g', 'PG'),
    assignment('early-sg', 'SG'),
    assignment('late-pg', 'UTIL'),
  ])
  assert.deepEqual(solve(['PG', 'SG', 'UTIL'], repeatingRoster, repeatingResult), repeatingResult)

  const extremeRoster = [
    player('finite-guard', ['PG'], 1, early),
    player('nan-late', ['PG'], Number.NaN, late),
    player('inf-late', ['PG'], Number.POSITIVE_INFINITY, late),
    player('huge-late', ['SG'], 1e12, late),
    player('neg-huge', ['SG'], -1e12, early),
  ]
  const extremeResult = solve(['PG', 'SG'], extremeRoster)
  assert.deepEqual(extremeResult, [
    assignment('finite-guard', 'PG'),
    assignment('huge-late', 'SG'),
  ])
})

Deno.test('the solver matches exact quantized primary and future-option objectives across 200 decimal and repeating-decimal rosters', () => {
  let seed = 4819
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296
  const positions = LINEUP_SLOT_ALLOWED_POSITIONS.UTIL
  const times = [early, '2026-11-04T01:00:00Z', late, null]
  const slots = ['PG', 'G', 'F', 'UTIL']
  const denoms = [3, 6, 7]
  const quantize = (value: number) => Math.round(Math.min(Math.max(value, -1e8), 1e8) * 1e4)
  const allowed = (slot: string, p: ReturnType<typeof player>) =>
    (LINEUP_SLOT_ALLOWED_POSITIONS[slot as keyof typeof LINEUP_SLOT_ALLOWED_POSITIONS] as readonly string[])
      .some(position => p.eligiblePositions.includes(position))
  const compare = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]
    return 0
  }
  for (let trial = 0; trial < 200; trial++) {
    const useRepeating = trial >= 100
    const roster = Array.from({ length: 6 }, (_, i) => {
      const proj = random() < 0.2
        ? 0
        : useRepeating
          ? (Math.floor(random() * 150) - 15) / denoms[Math.floor(random() * denoms.length)]
          : Math.round((random() * 50 - 5) * 100) / 100
      return {
        ...player(String(i), positions.filter(() => random() < 0.45), proj, times[Math.floor(random() * times.length)]),
        hasGame: random() < 0.8,
        avoidInLineup: random() < 0.2,
      }
    })
    const tip = (p: ReturnType<typeof player>) => p.hasGame && p.gameTime ? Date.parse(p.gameTime) : Infinity
    const cutoffs = [...new Set(roster.map(tip).filter(Number.isFinite))].sort((a, b) => a - b)
      .filter(time => roster.some(p => p.hasGame && !p.avoidInLineup && tip(p) > time))
    const score = (entries: ReturnType<typeof assignment>[]) => {
      const playing = entries.map(entry => roster.find(p => p.playerId === entry.playerId)!)
        .filter(p => p.hasGame && !p.avoidInLineup)
      return [entries.length, playing.reduce((sum, p) => sum + quantize(p.projected), 0), playing.length,
        ...cutoffs.flatMap(time => {
          const locked = entries.filter(entry => tip(roster.find(p => p.playerId === entry.playerId)!) <= time)
          const future = roster.filter(p => p.hasGame && !p.avoidInLineup && tip(p) > time)
          return [-locked.reduce((sum, entry) => sum + future.filter(p => allowed(entry.slotType, p)).length, 0),
            -locked.reduce((sum, entry) => sum + LINEUP_SLOT_ALLOWED_POSITIONS[entry.slotType as keyof typeof LINEUP_SLOT_ALLOWED_POSITIONS].length, 0)]
        })]
    }
    let optimum = score([])
    const search = (index: number, entries: ReturnType<typeof assignment>[]) => {
      if (index === slots.length) {
        const value = score(entries)
        if (compare(value, optimum) > 0) optimum = value
        return
      }
      search(index + 1, entries)
      for (const p of roster) {
        if (entries.some(entry => entry.playerId === p.playerId) || !allowed(slots[index], p)) continue
        search(index + 1, [...entries, assignment(p.playerId, slots[index])])
      }
    }
    search(0, [])
    const result = solve(slots, roster)
    assert.deepEqual(score(result), optimum, `trial ${trial}`)
    assert.equal(new Set(result.map(entry => entry.playerId)).size, result.length)
    for (const entry of result) assert(allowed(entry.slotType, roster.find(p => p.playerId === entry.playerId)!))
    assert.deepEqual(solve([...slots].reverse(), [...roster].reverse()), result)
    assert.deepEqual(solve(slots, roster, result), result)
  }
})

Deno.test('packed and unpacked solvers agree and non-digit ISO game times fall back safely', () => {
  const slots = ['PG', 'SG', 'G', 'SF', 'PF', 'F', 'C', 'UTIL']
  const baseRoster = [
    player('a', ['PG', 'SG'], 30, '2026-12-17T00:00:00Z'),
    player('b', ['PG'], 28, '2026-12-17T01:00:00Z'),
    player('c', ['SG', 'SF'], 26, '2026-12-17T02:00:00Z'),
    player('d', ['SF', 'PF'], 25, '2026-12-17T03:00:00Z'),
    player('e', ['PF', 'C'], 24, '2026-12-17T00:30:00.500Z'),
    player('f', ['C'], 22, '2026-12-17T/::00:00Z'),
    player('g', ['PG', 'SF'], 20, '2026-02-30T00:00:00Z'),
    player('h', ['SG', 'PF'], 19, null),
    player('i', ['PG', 'SG', 'SF'], 18, '2026-12-17T04:00:00Z'),
  ]
  const paddedRoster = [
    ...baseRoster,
    ...Array.from({ length: 122 }, (_, k) => ({ ...player(`pad-${k}`, ['PG'], 1, null), hasGame: false })),
  ]
  assert.deepEqual(solve(slots, paddedRoster), solve(slots, baseRoster))
  // Non-digit ASCII pair "/:" (-1*10 + 10 = 0) must not parse as 00:00:00Z; Date.parse returns NaN (unknown/late tipoff).
  const malformed = [player('bad-iso', ['PG'], 30, '2026-12-17T/::00:00Z'), player('early-p', ['PG'], 40, '2026-12-17T00:00:00Z')]
  const stored = [assignment('bad-iso', 'PG'), assignment('early-p', 'UTIL')]
  assert.deepEqual(solve(['PG', 'UTIL'], malformed, stored), [assignment('bad-iso', 'UTIL'), assignment('early-p', 'PG')])
})
