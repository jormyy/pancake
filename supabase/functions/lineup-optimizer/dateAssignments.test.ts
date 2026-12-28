Deno.env.set('SUPABASE_URL', 'http://127.0.0.1:9')
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'sb_secret_test')
Deno.env.set('PANCAKE_EDGE_INTERNAL_TOKEN', 'test-autoset')
let handler: (request: Request) => Promise<Response>
const serve = Object.getOwnPropertyDescriptor(Deno, 'serve')!
Object.defineProperty(Deno, 'serve', { configurable: true, value: (value: typeof handler) => { handler = value } })
try { await import('./index.ts') } finally { Object.defineProperty(Deno, 'serve', serve) }

for (const mode of ['manual', 'scheduled', 'scheduled-lock-timeout', 'future-empty', 'playing-replacement', 'locked', 'postponed', 'postponed-text', 'staggered', 'scheduled-staggered', 'manual-start-pin', 'manual-bench-pin', 'scheduled-start-pin', 'scheduled-bench-pin']) {
  Deno.test(`${mode} date optimizer fills slots and retains unreplaced starters`, async () => {
    const original = globalThis.fetch
    const date = '2099-01-02'
    let writes = 0
    const staggered = mode.includes('staggered')
    let assignments: { player_id: string; slot_type: string }[] = []
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init)
      const name = new URL(request.url).pathname.split('/').at(-1)
      if (name === 'leagues') return Response.json({ status: 'active' })
      if (name === 'league_seasons') return Response.json({ season_year: 2099, is_current: true })
      if (name === 'season_weeks') return Response.json([{ season_year: 2099, week_number: 1, week_start: '2098-12-29', week_end: '2099-01-04' }])
      if (name === 'nba_games' && staggered) return Response.json([
        { season_year: 2099, game_date: date, home_team: 'EARLY', away_team: 'OTHER', status: 'Scheduled', game_time: '2099-01-02T22:00:00Z', started_at: null },
        { season_year: 2099, game_date: date, home_team: 'LATE', away_team: 'THIRD', status: 'Scheduled', game_time: '2099-01-03T01:00:00Z', started_at: null },
      ])
      if (name === 'nba_games') return Response.json([{ season_year: 2099, game_date: date,
        home_team: ['playing-replacement', 'postponed', 'postponed-text', 'manual-start-pin', 'manual-bench-pin', 'scheduled-start-pin', 'scheduled-bench-pin'].includes(mode) ? 'BENCH' : 'LOCK', away_team: 'OTHER',
        status: mode === 'locked' ? 'InProgress' : 'Scheduled',
        game_status_text: mode === 'postponed-text' ? 'PPD' : mode === 'postponed' ? 'Postponed' : null, game_time: '2099-01-02T22:00:00Z', started_at: null }])
      if (name === 'roster_players' && staggered) return Response.json([
        { player_id: 'starter', players: { position: 'PG', eligible_positions: ['PG'], nba_team: 'EARLY', injury_status: null } },
        { player_id: 'replacement', players: { position: 'PG', eligible_positions: ['PG'], nba_team: 'LATE', injury_status: null } },
      ])
      if (name === 'roster_players') return Response.json([
        { player_id: 'starter', players: { position: 'PF', eligible_positions: ['PF'], nba_team: mode === 'locked' ? 'LOCK' : mode.includes('-pin') ? 'BENCH' : 'OFF', injury_status: null } },
        { player_id: 'replacement', players: { position: 'PF', eligible_positions: ['PF'], nba_team: 'BENCH', injury_status: null } },
        { player_id: 'guard', players: { position: 'PG', eligible_positions: ['PG'], nba_team: 'OFF', injury_status: null } },
      ])
      if (name === 'lineup_player_pins') {
        if (!new URL(request.url).searchParams.get('game_date')?.includes(date)) throw new Error('Pins must use the requested date.')
        return Response.json(mode.includes('-pin') ? [{ player_id: mode.includes('start-pin') ? 'starter' : 'replacement', pin: mode.includes('start-pin') ? 'start' : 'bench' }] : [])
      }
      if (name === 'lineup_slot_templates' && staggered) return Response.json([{ slot_type: 'PG', slot_count: 1 }, { slot_type: 'UTIL', slot_count: 1 }])
      if (name === 'lineup_slot_templates') return Response.json([{ slot_type: 'PF', slot_count: 1 }, { slot_type: 'PG', slot_count: 1 }])
      if (name === 'weekly_lineups' && staggered) return Response.json([
        { player_id: 'starter', slot_type: 'UTIL', is_auto_set: false, week_number: 1 },
        { player_id: 'replacement', slot_type: 'PG', is_auto_set: false, week_number: 1 },
      ])
      if (name === 'weekly_lineups') return Response.json(mode === 'future-empty' ? [] : [
        { player_id: 'starter', slot_type: 'PF', is_auto_set: false, week_number: 1, players: { nba_team: mode === 'locked' ? 'LOCK' : 'OFF' } },
      ])
      if (name === 'get_league_projection_rows') return Response.json([
        { player_id: 'starter', projection_fantasy_points: 10 },
        { player_id: 'replacement', projection_fantasy_points: 50 },
        { player_id: 'guard', projection_fantasy_points: 20 },
      ])
      if (name === 'auto_set_lineup_service_atomic') {
        writes++
        if (mode === 'scheduled-lock-timeout' && writes === 1) {
          return Response.json({ code: '55P03', message: 'canceling statement due to lock timeout' }, { status: 500 })
        }
        assignments = (await request.json()).p_assignments
        return new Response(null, { status: 204 })
      }
      if (name === 'lineup_optimizer_settings') return request.method === 'GET'
        ? Response.json([{ league_id: 'league', league_season_id: 'season', member_id: 'member', last_optimized_at: null }])
        : new Response(null, { status: 204 })
      if (name === 'sync_runs') return request.method === 'POST' ? Response.json({ id: 'sync' }) : new Response(null, { status: 204 })
      throw new Error(`Unexpected database request ${name}`)
    }
    try {
      const response = await handler(new Request('http://127.0.0.1:9/lineup-optimizer', {
        method: 'POST', headers: { 'x-internal-function-token': 'test-autoset', 'content-type': 'application/json' },
        body: JSON.stringify(mode.startsWith('scheduled') ? { date } : { mode: 'rest_of_season', dates: [date], leagueId: 'league', leagueSeasonId: 'season', memberId: 'member' }),
      }))
      const body = await response.json()
      if (response.status !== 200 || body.failed !== 0 || body.optimized !== 1) throw new Error(`Date optimization failed: ${JSON.stringify(body)}`)
      if (mode === 'scheduled-lock-timeout' && writes !== 2) throw new Error('A rolled back lineup needs one more write')
      if (staggered) {
        if (assignments.length !== 2 || !assignments.some(entry => entry.player_id === 'starter' && entry.slot_type === 'PG')
          || !assignments.some(entry => entry.player_id === 'replacement' && entry.slot_type === 'UTIL')) throw new Error('Date path discards tipoff order.')
        return
      }
      if (assignments.length !== 2 || !assignments.some(entry => entry.player_id === 'guard' && entry.slot_type === 'PG')) throw new Error('An eligible no-game slot remains empty.')
      const expected = ['future-empty', 'playing-replacement'].includes(mode) ? 'replacement' : 'starter'
      if (!assignments.some(entry => entry.player_id === expected && entry.slot_type === 'PF')) throw new Error('The wrong PF starts.')
    } finally { globalThis.fetch = original }
  })
}

// Intent: unplayed past-tipoff postponed, cancelled, and suspended NBA games must not skip
// scheduled Auto Lineup dates or lock starters in scheduled/rest_of_season optimization, while
// playable past-tipoff games and games suspended after play began must stay locked.
const PAST_TIPOFF_CASES: {
  label: string
  mode: 'scheduled' | 'rest_of_season'
  status: string
  gameStatusText: string | null
  homeScore?: number
  awayScore?: number
  liveScoreboardElapsedSeconds?: number | null
  liveStatsElapsedSeconds?: number | null
  expectSkippedDate: boolean
  expectStarter: 'starter' | 'replacement'
}[] = [
  { label: 'scheduled past-tipoff postponed', mode: 'scheduled', status: 'Scheduled', gameStatusText: 'PPD - postponed', expectSkippedDate: false, expectStarter: 'replacement' },
  { label: 'scheduled past-tipoff cancelled', mode: 'scheduled', status: 'Scheduled', gameStatusText: 'Cancelled: absent from complete schedule', expectSkippedDate: false, expectStarter: 'replacement' },
  { label: 'scheduled past-tipoff unplayed suspended', mode: 'scheduled', status: 'InProgress', gameStatusText: 'Suspended', expectSkippedDate: false, expectStarter: 'replacement' },
  { label: 'scheduled suspended after score', mode: 'scheduled', status: 'InProgress', gameStatusText: 'Suspended', homeScore: 28, awayScore: 24, expectSkippedDate: true, expectStarter: 'starter' },
  { label: 'scheduled suspended after scoreboard elapsed', mode: 'scheduled', status: 'InProgress', gameStatusText: 'Suspended', liveScoreboardElapsedSeconds: 600, expectSkippedDate: true, expectStarter: 'starter' },
  { label: 'scheduled suspended after stats elapsed', mode: 'scheduled', status: 'InProgress', gameStatusText: 'Suspended', liveStatsElapsedSeconds: 300, expectSkippedDate: true, expectStarter: 'starter' },
  { label: 'scheduled past-tipoff playable control', mode: 'scheduled', status: 'Scheduled', gameStatusText: null, expectSkippedDate: true, expectStarter: 'starter' },
  { label: 'rest_of_season past-tipoff postponed', mode: 'rest_of_season', status: 'Scheduled', gameStatusText: 'PPD - postponed', expectSkippedDate: false, expectStarter: 'replacement' },
  { label: 'rest_of_season past-tipoff cancelled', mode: 'rest_of_season', status: 'Scheduled', gameStatusText: 'Cancelled: absent from complete schedule', expectSkippedDate: false, expectStarter: 'replacement' },
  { label: 'rest_of_season past-tipoff unplayed suspended', mode: 'rest_of_season', status: 'InProgress', gameStatusText: 'Suspended', expectSkippedDate: false, expectStarter: 'replacement' },
  { label: 'rest_of_season suspended after score', mode: 'rest_of_season', status: 'InProgress', gameStatusText: 'Suspended', homeScore: 28, awayScore: 24, expectSkippedDate: false, expectStarter: 'starter' },
  { label: 'rest_of_season suspended after scoreboard elapsed', mode: 'rest_of_season', status: 'InProgress', gameStatusText: 'Suspended', liveScoreboardElapsedSeconds: 600, expectSkippedDate: false, expectStarter: 'starter' },
  { label: 'rest_of_season suspended after stats elapsed', mode: 'rest_of_season', status: 'InProgress', gameStatusText: 'Suspended', liveStatsElapsedSeconds: 300, expectSkippedDate: false, expectStarter: 'starter' },
  { label: 'rest_of_season past-tipoff playable control', mode: 'rest_of_season', status: 'Scheduled', gameStatusText: null, expectSkippedDate: false, expectStarter: 'starter' },
]

for (const testCase of PAST_TIPOFF_CASES) {
  Deno.test(`${testCase.label} respects game availability for past-tipoff lock checks`, async () => {
    const original = globalThis.fetch
    const date = '2099-01-02'
    const writes: { player_id: string; slot_type: string; is_auto_set: boolean }[][] = []
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const name = url.pathname.split('/').at(-1)
      if (name === 'leagues') return Response.json({ status: 'active' })
      if (name === 'league_seasons') return Response.json({ season_year: 2099, is_current: true })
      if (name === 'season_weeks') return Response.json([{ season_year: 2099, week_number: 1, week_start: '2098-12-29', week_end: '2099-01-04' }])
      if (name === 'nba_games') {
        const select = url.searchParams.get('select') ?? ''
        for (const col of ['home_score', 'away_score', 'live_scoreboard_elapsed_seconds', 'live_stats_elapsed_seconds']) {
          if (!select.includes(col)) throw new Error(`nba_games select must include ${col}: ${select}`)
        }
        return Response.json([
          {
            season_year: 2099, game_date: date, home_team: 'EARLY', away_team: 'OPP1',
            status: testCase.status, game_status_text: testCase.gameStatusText,
            game_time: '2020-01-02T22:00:00Z', started_at: '2020-01-02T22:00:00Z',
            home_score: testCase.homeScore ?? 0, away_score: testCase.awayScore ?? 0,
            live_scoreboard_elapsed_seconds: testCase.liveScoreboardElapsedSeconds ?? null,
            live_stats_elapsed_seconds: testCase.liveStatsElapsedSeconds ?? null,
          },
          {
            season_year: 2099, game_date: date, home_team: 'LATE', away_team: 'OPP2',
            status: 'Scheduled', game_status_text: null,
            game_time: '2099-01-03T01:00:00Z', started_at: null,
            home_score: 0, away_score: 0,
            live_scoreboard_elapsed_seconds: null, live_stats_elapsed_seconds: null,
          },
        ])
      }
      if (name === 'roster_players') return Response.json([
        { player_id: 'starter', players: { position: 'PF', eligible_positions: ['PF'], nba_team: 'EARLY', injury_status: null } },
        { player_id: 'replacement', players: { position: 'PF', eligible_positions: ['PF'], nba_team: 'LATE', injury_status: null } },
      ])
      if (name === 'lineup_player_pins') return Response.json([])
      if (name === 'lineup_slot_templates') return Response.json([{ slot_type: 'PF', slot_count: 1 }])
      if (name === 'weekly_lineups') return Response.json([
        { player_id: 'starter', slot_type: 'PF', is_auto_set: false, week_number: 1, players: { nba_team: 'EARLY' } },
      ])
      if (name === 'get_league_projection_rows') return Response.json([
        { player_id: 'starter', projection_fantasy_points: 10 },
        { player_id: 'replacement', projection_fantasy_points: 50 },
      ])
      if (name === 'auto_set_lineup_service_atomic') {
        writes.push((await request.json()).p_assignments)
        return new Response(null, { status: 204 })
      }
      if (name === 'auto_manage_ir_service') return Response.json({ moves: [], skipped: [], notices: [] })
      if (name === 'lineup_optimizer_settings') return request.method === 'GET'
        ? Response.json([{ league_id: 'league', league_season_id: 'season', member_id: 'member', last_optimized_at: null }])
        : new Response(null, { status: 204 })
      if (name === 'sync_runs') return request.method === 'POST' ? Response.json({ id: 'sync' }) : new Response(null, { status: 204 })
      throw new Error(`Unexpected database request ${name}`)
    }
    try {
      const response = await handler(new Request('http://127.0.0.1:9/lineup-optimizer', {
        method: 'POST', headers: { 'x-internal-function-token': 'test-autoset', 'content-type': 'application/json' },
        body: JSON.stringify(testCase.mode === 'scheduled'
          ? { date }
          : { mode: 'rest_of_season', dates: [date], leagueId: 'league', leagueSeasonId: 'season', memberId: 'member' }),
      }))
      const body = await response.json()
      if (response.status !== 200 || body.failed !== 0) throw new Error(`Optimizer request failed: ${JSON.stringify(body)}`)
      if (testCase.expectSkippedDate) {
        if (body.dates !== 0 || body.optimized !== 0 || writes.length !== 0) {
          throw new Error(`Playable past-tipoff game should skip scheduled date: ${JSON.stringify({ body, writes })}`)
        }
        return
      }
      if (body.dates !== 1 || body.optimized !== 1) throw new Error(`Expected date to optimize: ${JSON.stringify(body)}`)
      if (testCase.expectStarter === 'starter') {
        // Locked playable starter already matches stored lineup, so no write is expected.
        if (writes.length !== 0) throw new Error(`Playable past-tipoff starter should stay locked: ${JSON.stringify(writes)}`)
        return
      }
      const assignments = writes[0]
      if (writes.length !== 1 || !assignments || assignments.length !== 1 || assignments[0].player_id !== 'replacement' || assignments[0].slot_type !== 'PF') {
        throw new Error(`Expected unavailable past-tipoff starter to be replaced by replacement: ${JSON.stringify(writes)}`)
      }
    } finally { globalThis.fetch = original }
  })
}
