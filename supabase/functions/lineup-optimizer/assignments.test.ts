import type { AssignablePlayer } from './assignments.ts'

const { chooseBestAssignments } = await import('./assignments.ts')
const { LINEUP_SLOT_ALLOWED_POSITIONS } = await import('../_shared/lineupSlots.ts')
const SLOT_ELIGIBLE: Partial<Record<string, readonly string[]>> = LINEUP_SLOT_ALLOWED_POSITIONS

const player = (index: number, eligiblePositions: string[], projected = 10): AssignablePlayer => ({
  playerId: `p${index}`,
  eligiblePositions,
  projected,
  avoidInLineup: false,
})

function boundaryRoster(size: number): AssignablePlayer[] {
  return Array.from({ length: size }, (_, index) =>
    player(index, index === 0 ? ['PG'] : index === size - 1 ? ['C'] : []))
}

Deno.test('auto-set never reuses a player at or beyond the 53-bit Number boundary', () => {
  for (const size of [53, 54, 55, 64, 80]) {
    const assignments = chooseBestAssignments(['PG', 'C', 'UTIL'], boundaryRoster(size), () => true)
    const ids = assignments.map((assignment) => assignment.playerId)
    if (new Set(ids).size !== ids.length) throw new Error(`${size}-player roster reused a player: ${JSON.stringify(assignments)}`)
    if (assignments.length !== 2 || !ids.includes('p0') || !ids.includes(`p${size - 1}`)) {
      throw new Error(`${size}-player roster chose ${JSON.stringify(assignments)}`)
    }
  }
  const brokenAt54 = numberMaskReference(['PG', 'C', 'UTIL'], boundaryRoster(54), () => true).map((a) => a.playerId)
  if (new Set(brokenAt54).size === brokenAt54.length) throw new Error('reference no longer reproduces the 54-player defect')
})

function numberMaskReference(slots: string[], players: AssignablePlayer[], hasGame: (p: AssignablePlayer) => boolean) {
  type Score = { filled: number; healthy: number; game: number; projected: number }
  type Result = { assignments: { playerId: string; slotType: string }[]; score: Score }
  const memo = new Map<string, Result>()
  const compare = (a: Score, b: Score) => a.filled - b.filled || a.healthy - b.healthy || a.game - b.game || a.projected - b.projected
  function search(slotIndex: number, mask: number): Result {
    if (slotIndex >= slots.length) return { assignments: [], score: { filled: 0, healthy: 0, game: 0, projected: 0 } }
    const key = `${slotIndex}:${mask}`
    const cached = memo.get(key)
    if (cached) return cached
    let best = search(slotIndex + 1, mask)
    const eligible = SLOT_ELIGIBLE[slots[slotIndex]] ?? []
    for (let i = 0; i < players.length; i++) {
      if (Math.floor(mask / 2 ** i) % 2 === 1) continue
      const p = players[i]
      if (!p.eligiblePositions.some((position) => eligible.includes(position))) continue
      const next = search(slotIndex + 1, mask + 2 ** i)
      const candidate = {
        assignments: [{ playerId: p.playerId, slotType: slots[slotIndex] }, ...next.assignments],
        score: { filled: next.score.filled + 1, healthy: next.score.healthy + (p.avoidInLineup ? 0 : 1), game: next.score.game + (hasGame(p) ? 1 : 0), projected: next.score.projected + p.projected },
      }
      if (compare(candidate.score, best.score) > 0) best = candidate
    }
    memo.set(key, best)
    return best
  }
  return search(0, 0).assignments
}

Deno.test('auto-set preserves the exhaustive filled healthy game and projection optimum', () => {
  let seed = 7
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const positions = ['PG', 'SG', 'SF', 'PF', 'C']
  const slotPool = ['PG', 'SG', 'G', 'SF', 'PF', 'F', 'C', 'UTIL', 'UTIL', 'UTIL']
  for (let trial = 0; trial < 400; trial++) {
    const size = 1 + Math.floor(random() * 9)
    const players = Array.from({ length: size }, (_, index) => ({
      ...player(index, positions.filter(() => random() < 0.35), (Math.floor(random() * 400) - 200) / 100),
      avoidInLineup: random() < 0.2,
    }))
    const slots = slotPool.filter(() => random() < 0.6)
    const gameDay = new Set(players.filter(() => random() < 0.7).map((p) => p.playerId))
    const hasGame = (p: AssignablePlayer) => gameDay.has(p.playerId)
    const score = (assignments: { playerId: string }[]) => assignments.reduce((result, assignment) => {
      const p = players.find(p => p.playerId === assignment.playerId)!
      return [result[0] + 1, result[1] + (p.avoidInLineup ? 0 : 1), result[2] + (hasGame(p) ? 1 : 0), result[3] + p.projected]
    }, [0, 0, 0, 0])
    const actual = score(chooseBestAssignments(slots, players, hasGame))
    const expected = score(numberMaskReference(slots, players, hasGame))
    if (actual.some((value, index) => Math.abs(value - expected[index]) > 1e-8)) throw new Error(`trial ${trial} differs: ${actual} vs ${expected}`)
  }
})

Deno.test('projection objective skips negative scores while the default keeps manual fill behavior', () => {
  const players = [player(0, ['PG'], -10), player(1, ['C'], -5)]
  if (chooseBestAssignments(['PG', 'UTIL'], players, () => true).length !== 2) throw new Error('Manual fill behavior changes.')
  if (chooseBestAssignments(['PG', 'UTIL'], players, () => true, 'projection').length !== 0) throw new Error('Negative projection lowers the optimum.')
})

Deno.test('projection objective solves broad 80-player eligibility without repeated players', () => {
  const slots = ['PG', 'SG', 'SF', 'PF', 'C', 'G', 'F', 'UTIL']
  const players = Array.from({ length: 80 }, (_, i) => player(i, ['PG', 'SG', 'SF', 'PF', 'C'], i))
  const result = chooseBestAssignments(slots, players, () => true, 'projection')
  const actual = result.reduce((sum, a) => sum + players.find((p) => p.playerId === a.playerId)!.projected, 0)
  const expected = players.map((p) => p.projected).sort((a, b) => b - a).slice(0, slots.length).reduce((a, b) => a + b, 0)
  if (result.length !== slots.length || new Set(result.map((a) => a.playerId)).size !== result.length || actual !== expected) throw new Error('Broad eligibility loses the optimum.')
})

Deno.test('projection objective matches exhaustive weighted assignment across injuries and flexible slots', () => {
  let seed = 42
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296
  const positions = ['PG', 'SG', 'SF', 'PF', 'C', 'G', 'F']
  for (let trial = 0; trial < 300; trial++) {
    const slots = ['PG', 'G', 'F', 'UTIL'].filter(() => random() < 0.8)
    const players = Array.from({ length: 6 }, (_, i) => ({
      ...player(i, positions.filter(() => random() < 0.4), Math.round((random() * 30 - 10) * 100) / 100),
      avoidInLineup: random() < 0.2,
    }))
    const playing = new Set(players.filter(() => random() < 0.8).map((p) => p.playerId))
    const available = players.filter((p) => !p.avoidInLineup && playing.has(p.playerId))
    const search = (slot: number, used: Set<string>): number => {
      if (slot === slots.length) return 0
      let best = search(slot + 1, used)
      for (const p of available) {
        if (used.has(p.playerId) || !p.eligiblePositions.some((position) => (SLOT_ELIGIBLE[slots[slot]] ?? []).includes(position))) continue
        best = Math.max(best, p.projected + search(slot + 1, new Set([...used, p.playerId])))
      }
      return best
    }
    const result = chooseBestAssignments(slots, players, (p) => playing.has(p.playerId), 'projection')
    const actual = result.reduce((sum, a) => sum + players.find((p) => p.playerId === a.playerId)!.projected, 0)
    if (Math.abs(actual - search(0, new Set())) > 1e-8 || new Set(result.map((a) => a.playerId)).size !== result.length) throw new Error(`Weighted optimum differs in trial ${trial}.`)
    if (JSON.stringify(result) !== JSON.stringify(chooseBestAssignments(slots, players, (p) => playing.has(p.playerId), 'projection'))) throw new Error('Identical inputs change assignments.')
  }
})

Deno.test('zero projection players never remain benched beside eligible empty slots', () => {
  let seed = 617
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296
  const positions = ['PG', 'SG', 'SF', 'PF', 'C']
  const slots = ['PG', 'SG', 'SF', 'PF', 'C', 'G', 'F', 'UTIL']
  for (let trial = 0; trial < 1000; trial++) {
    const players = Array.from({ length: 10 }, (_, i) => player(i, positions.filter(() => random() < 0.3), random() < 0.8 ? 0 : 10))
    const result = chooseBestAssignments(slots, players, () => true, 'projection')
    if (result.length !== numberMaskReference(slots, players, () => true).length) {
      throw new Error(`Zero-score ties leave a fillable slot empty in trial ${trial}.`)
    }
    const used = new Set(result.map((row) => row.playerId))
    for (const slot of slots.filter((slot) => !result.some((row) => row.slotType === slot))) {
      if (players.some((p) => !used.has(p.playerId) && p.eligiblePositions.some((position) => SLOT_ELIGIBLE[slot]?.includes(position)))) {
        throw new Error(`Healthy zero projection player is benched beside an eligible empty ${slot} slot in trial ${trial}.`)
      }
    }
  }
})

Deno.test('filled objective solves a 20-player 10-slot roster within 100 ms', () => {
  const positions = ['PG', 'SG', 'SF', 'PF', 'C']
  const players = Array.from({ length: 20 }, (_, index) => player(index, [positions[index % 5], positions[(index + 1) % 5]], index))
  const start = performance.now()
  const result = chooseBestAssignments(['PG', 'SG', 'SF', 'PF', 'C', 'G', 'F', 'UTIL', 'UTIL', 'UTIL'], players, () => true)
  const elapsed = performance.now() - start
  if (result.length !== 10 || new Set(result.map(row => row.playerId)).size !== 10) throw new Error('The lineup is incomplete.')
  if (elapsed >= 100) throw new Error(`20-player lineup takes ${elapsed.toFixed(1)} ms.`)
})

Deno.test('projection objective fills eligible zero-projection slots under 2-decimal and repeating-decimal projections', () => {
  // Regression for IEEE-754 Float64 drift in chooseBestAssignments preventing secondary slot-fill tie-breaking.
  const slots = ['PG', 'SG', 'G', 'UTIL']
  const twoDecimalPlayers = [
    player(0, ['SF'], 35.2),
    player(1, ['PF'], 38.36),
    player(2, ['SG', 'SF'], 33.22),
    player(3, ['PG', 'SG'], 10.49),
    player(4, ['SG'], 0),
  ]
  const twoDecimalResult = chooseBestAssignments(slots, twoDecimalPlayers, () => true, 'projection')
  if (twoDecimalResult.length !== 4 || !twoDecimalResult.some(row => row.playerId === 'p4')) {
    throw new Error(`2-decimal projection drift left a fillable slot empty: ${JSON.stringify(twoDecimalResult)}`)
  }

  const repeatingPlayers = [
    player(0, ['PG', 'SG'], 54 / 7),
    player(1, ['PF'], 28),
    player(2, ['SG'], 32),
    player(3, ['PF', 'C'], 35 / 3),
    player(4, ['SG', 'SF'], 0),
  ]
  const repeatingResult = chooseBestAssignments(slots, repeatingPlayers, () => true, 'projection')
  if (repeatingResult.length !== 4 || !repeatingResult.some(row => row.playerId === 'p4')) {
    throw new Error(`Repeating-decimal projection drift left a fillable slot empty: ${JSON.stringify(repeatingResult)}`)
  }

  const boundedPlayers = [
    player(0, ['PG'], Number.NaN),
    player(1, ['SG'], Number.POSITIVE_INFINITY),
    player(2, ['SF'], 1e12),
    player(3, ['PF'], -1e12),
  ]
  const boundedProjection = chooseBestAssignments(['PG', 'SG', 'SF', 'PF'], boundedPlayers, () => true, 'projection')
  if (boundedProjection.length !== 3 || boundedProjection.some(row => row.playerId === 'p3')) {
    throw new Error(`Non-finite or clamped projections behaved unexpectedly in projection mode: ${JSON.stringify(boundedProjection)}`)
  }
  const boundedFilled = chooseBestAssignments(['PG', 'SG', 'SF', 'PF'], boundedPlayers, () => true, 'filled')
  if (boundedFilled.length !== 4) {
    throw new Error(`Non-finite or clamped projections left a slot empty in filled mode: ${JSON.stringify(boundedFilled)}`)
  }
})

Deno.test('projection objective matches exact quantized total and slot count across decimal and repeating-decimal rosters', () => {
  let seed = 77777
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296
  const positions = ['PG', 'SG', 'SF', 'PF', 'C']
  const slots = ['PG', 'SG', 'G', 'UTIL']
  const denoms = [3, 6, 7, 9]
  const quantize = (value: number) => Math.round(Math.min(Math.max(value, -1e8), 1e8) * 1e4)
  for (let trial = 0; trial < 400; trial++) {
    const useRepeating = trial >= 200
    const players = Array.from({ length: 6 }, (_, i) => {
      const eligible = positions.filter(() => random() < 0.45)
      if (!eligible.length) eligible.push(positions[i % positions.length])
      const projected = random() < 0.3
        ? 0
        : useRepeating
          ? (Math.floor(random() * 150) + 1) / denoms[Math.floor(random() * denoms.length)]
          : Math.round((1 + random() * 50) * 100) / 100
      return player(i, eligible, projected)
    })
    const search = (slot: number, used: Set<string>): [number, number] => {
      if (slot === slots.length) return [0, 0]
      let best = search(slot + 1, used)
      for (const p of players) {
        if (used.has(p.playerId) || !p.eligiblePositions.some(pos => (SLOT_ELIGIBLE[slots[slot]] ?? []).includes(pos))) continue
        const next = search(slot + 1, new Set([...used, p.playerId]))
        const candidate: [number, number] = [quantize(p.projected) + next[0], 1 + next[1]]
        if (candidate[0] > best[0] || (candidate[0] === best[0] && candidate[1] > best[1])) best = candidate
      }
      return best
    }
    const result = chooseBestAssignments(slots, players, () => true, 'projection')
    const actualTotal = result.reduce((sum, a) => sum + quantize(players.find(p => p.playerId === a.playerId)!.projected), 0)
    const [expectedTotal, expectedCount] = search(0, new Set())
    if (actualTotal !== expectedTotal || result.length !== expectedCount) {
      throw new Error(`Decimal projection trial ${trial} got (${actualTotal}, ${result.length}) vs exact (${expectedTotal}, ${expectedCount})`)
    }
  }
})
