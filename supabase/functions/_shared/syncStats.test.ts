import { deepStrictEqual as assertEquals } from 'node:assert'
import type { NBABoxScorePlayer } from './nba.ts'

Deno.env.set('SUPABASE_URL', 'http://127.0.0.1:1')
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'local-row-builder-test')
const { buildStatRow, syncLiveStatsGames } = await import('./syncStats.ts')

function player(played: unknown, minutes: unknown): NBABoxScorePlayer {
  return {
    personId: 1,
    name: 'DNP semantic control',
    played,
    statistics: { minutes, points: 12, reboundsTotal: 10, assists: 10, turnovers: 2 },
  } as unknown as NBABoxScorePlayer
}

const cases: [string, unknown, unknown, boolean, number | null][] = [
  ['provider DNP zero minutes', '0', 'PT00M00.00S', true, 0],
  ['numeric provider DNP', 0, 'PT00M00.00S', true, 0],
  ['provider DNP takes precedence over minutes', '0', 'PT12M30.00S', true, 12.5],
  ['played zero minutes', '1', 'PT00M00.00S', false, 0],
  ['numeric played zero minutes', 1, 'PT00M00.00S', false, 0],
  ['played positive minutes', '1', 'PT12M30.00S', false, 12.5],
  ['short appearance with provider flag', '1', 'PT00M23.00S', false, 0.38],
  ['short appearance without provider flag', undefined, 'PT00M23.00S', false, 0.38],
  ['short appearance below one second', '1', 'PT00M00.60S', false, 0.01],
  ['played missing minutes', '1', undefined, false, null],
  ['played null minutes', '1', null, false, null],
  ['played invalid minutes', '1', 'invalid', false, null],
  ['absent flag zero minutes', undefined, 'PT00M00.00S', false, 0],
  ['null flag positive minutes', null, 'PT12M30.00S', false, 12.5],
  ['invalid flag positive minutes', 'invalid', 'PT12M30.00S', false, 12.5],
  ['boolean is not provider zero', false, 'PT00M00.00S', false, 0],
  ['empty string is not provider zero', '', 'PT00M00.00S', false, 0],
  ['absent flag missing minutes', undefined, undefined, true, null],
  ['null flag null minutes', null, null, true, null],
  ['invalid flag invalid minutes', 'invalid', 'invalid', true, null],
  ['unparseable numeric duration', undefined, 'PT0M.S', true, null],
  ['non-string duration', undefined, 0, true, null],
]
for (const [label, played, minutes, dnp, parsedMinutes] of cases) {
  Deno.test(label, () => {
    const row = buildStatRow(player(played, minutes), 'player', 'game', 2025, 5)
    assertEquals(row.did_not_play, dnp)
    assertEquals(row.minutes_played, parsedMinutes)
    assertEquals([row.points, row.rebounds, row.assists, row.turnovers], [12, 10, 10, 2])
    assertEquals([row.double_double, row.triple_double], [true, true])
  })
}

Deno.test('a later provider revision can correct participation in either direction', () => {
  const rows = ['0', '1', '0'].map((played) =>
    buildStatRow(player(played, 'PT00M00.00S'), 'player', 'game', 2025, 5)
  )
  assertEquals(rows.map((row) => row.did_not_play), [true, false, true])
  assertEquals(rows.map((row) => row.points), [12, 12, 12])
})

Deno.test('paused live snapshots clear on_court_player_ids while active play preserves them', async () => {
  const original = globalThis.fetch
  const written: Record<string, string[]> = {}
  const baseStats = {
    minutes: 'PT12M00.00S', points: 10, reboundsTotal: 2, reboundsOffensive: 0, reboundsDefensive: 2,
    assists: 1, steals: 0, blocks: 0, turnovers: 0, foulsPersonal: 1, plusMinusPoints: 2,
    fieldGoalsMade: 4, fieldGoalsAttempted: 8, threePointersMade: 2, threePointersAttempted: 4,
    freeThrowsMade: 0, freeThrowsAttempted: 0,
  }
  const makePlayer = (personId: number) => ({
    personId, name: `Player ${personId}`, played: '1', oncourt: '1', statistics: baseStats,
  }) as unknown as NBABoxScorePlayer
  const cases = [
    ['active', 2, 'PT06M15.00S', 'Q2 6:15', 2],
    ['halftime', 2, 'PT00M00.00S', 'Halftime', 0],
    ['end-q1', 1, '', 'End Q1', 0],
    ['delay', 2, 'PT04M10.00S', 'Game delay', 0],
    ['zero-clock', 3, 'PT00M00.00S', 'Q3 0:00', 0],
  ] as const
  let currentLabel = ''
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    const name = new URL(req.url).pathname.split('/').at(-1)!
    if (name === 'assert_nba_game_unambiguous') return Response.json(null)
    if (name === 'resolve_player_imports_atomic') {
      const body = await req.json() as { p_records: { provider_id: string }[] }
      return Response.json({
        stale_draft_numbers_cleared: 0,
        results: body.p_records.map((r, i) => ({ index: i, player_id: `player-${r.provider_id}`, action: 'updated' })),
      })
    }
    if (name === 'save_live_feed_snapshot_atomic') {
      const body = await req.json() as { p_snapshot: { on_court_player_ids: string[] } }
      written[currentLabel] = body.p_snapshot.on_court_player_ids
      return Response.json(2)
    }
    throw new Error(`Unexpected ${name}`)
  }
  try {
    for (const [label, period, gameClock, gameStatusText, expectedCount] of cases) {
      currentLabel = label
      const res = await syncLiveStatsGames(
        [{ id: `game-${label}`, nba_game_id: '0022600144', season_year: 2027, week_number: 2, status: 'InProgress' }],
        {
          loadBoxScore: async () => ({
            gameId: '0022600144', gameEt: null, gameStatus: 2, period, gameClock, gameStatusText,
            sourceUpdatedAt: '2026-10-30T01:00:50Z', liveSource: 'nba',
            homeTeam: { teamTricode: 'ATL', score: 10, players: [makePlayer(1)] },
            awayTeam: { teamTricode: 'CLE', score: 10, players: [makePlayer(2)] },
          }),
        },
      )
      assertEquals(res.failures, [])
      assertEquals(written[label].length, expectedCount)
    }
  } finally { globalThis.fetch = original }
})

Deno.test('syncLiveStatsGames rejects contradictory live point totals and preserves nullable ESPN minutes without marking DNP', async () => {
  const original = globalThis.fetch
  const savedPayloads: { stats: { minutes_played: number | null; did_not_play: boolean }[] }[] = []
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    const name = new URL(req.url).pathname.split('/').at(-1)!
    if (name === 'assert_nba_game_unambiguous') return Response.json(null)
    if (name === 'resolve_player_imports_atomic') {
      const body = await req.json() as { p_records: { provider_id: string }[] }
      return Response.json({
        stale_draft_numbers_cleared: 0,
        results: body.p_records.map((r, i) => ({ index: i, player_id: `player-${r.provider_id}`, action: 'updated' })),
      })
    }
    if (name === 'save_live_feed_snapshot_atomic') {
      const body = await req.json() as { p_snapshot: { stats: { minutes_played: number | null; did_not_play: boolean }[] } }
      savedPayloads.push(body.p_snapshot)
      return Response.json(2)
    }
    throw new Error(`Unexpected ${name}`)
  }
  const makePlayer = (id: number, points: number, minutes = 'PT12M00.00S') => ({
    personId: id, name: `Player ${id}`, played: 1, oncourt: '1',
    statistics: {
      minutes, points, reboundsTotal: 2, reboundsOffensive: 1, reboundsDefensive: 1,
      assists: 1, steals: 0, blocks: 0, turnovers: 0, foulsPersonal: 1, plusMinusPoints: 0,
      fieldGoalsMade: 1, fieldGoalsAttempted: 2, threePointersMade: 0, threePointersAttempted: 0,
      freeThrowsMade: 0, freeThrowsAttempted: 0,
    },
  })
  try {
    const bad = await syncLiveStatsGames(
      [{ id: 'game-bad', nba_game_id: '0022600462', season_year: 2027, week_number: 2, status: 'InProgress' }],
      {
        loadBoxScore: async () => ({
          gameId: '0022600462', gameEt: null, gameStatus: 2, period: 3, gameClock: 'PT04M37.00S', gameStatusText: 'Q3 4:37',
          sourceUpdatedAt: '2026-12-30T01:39:57Z', liveSource: 'nba',
          homeTeam: { teamTricode: 'ATL', score: 62, players: [makePlayer(1, 62)] },
          awayTeam: { teamTricode: 'CHI', score: 62, players: [makePlayer(2, 60)] },
        }),
      },
    )
    assertEquals(bad.failures.length, 1)
    assertEquals(savedPayloads.length, 0)

    const nullableMin = await syncLiveStatsGames(
      [{ id: 'game-min', nba_game_id: '0022600463', season_year: 2027, week_number: 2, status: 'InProgress' }],
      {
        loadBoxScore: async () => ({
          gameId: '0022600463', gameEt: null, gameStatus: 2, period: 1, gameClock: 'PT05M23.00S', gameStatusText: 'Q1 5:23',
          sourceUpdatedAt: '2026-12-30T00:19:19Z', liveSource: 'espn', livePlayerIds: ['p-home', 'p-away'],
          homeTeam: { teamTricode: 'CHA', score: 2, players: [makePlayer(1, 2, '')] },
          awayTeam: { teamTricode: 'ORL', score: 0, players: [makePlayer(2, 0, '')] },
        }),
      },
    )
    assertEquals(nullableMin.failures, [])
    assertEquals(savedPayloads.length, 1)
    assertEquals(savedPayloads[0].stats[0].minutes_played, null)
    assertEquals(savedPayloads[0].stats[0].did_not_play, false)
  } finally { globalThis.fetch = original }
})
