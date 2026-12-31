import assert from 'node:assert/strict'
import { computeForecast, type ForecastContext } from './compute.ts'

function fixture(): ForecastContext {
  return {
    matchupId: 'matchup', observedAt: '2025-02-10T12:00:00Z', today: '2025-02-10', weekEnd: '2025-02-16', isFinalized: false,
    teams: [{ memberId: 'home', currentPoints: 100 }, { memberId: 'away', currentPoints: 90 }],
    roster: [
      { member_id: 'home', player_id: 'guard', nba_team: 'BOS', eligible_positions: ['PG'], injury_status: null, is_on_ir: false, is_on_taxi: false },
      { member_id: 'home', player_id: 'bench', nba_team: 'BOS', eligible_positions: ['PG'], injury_status: null, is_on_ir: false, is_on_taxi: false },
      { member_id: 'away', player_id: 'center', nba_team: 'NYK', eligible_positions: ['C'], injury_status: null, is_on_ir: false, is_on_taxi: false },
    ],
    games: [{ id: 'game', game_date: '2025-02-10', home_team: 'BOS', away_team: 'NYK', status: 'Scheduled',
      game_time: '2025-02-11T00:00:00Z', started_at: null, live_scoreboard_elapsed_seconds: null, live_stats_elapsed_seconds: null }],
    projections: [['guard', 30], ['bench', 50], ['center', 40]].map(([player, points]) => ({
      requested_date: '2025-02-10', player_id: String(player), projection_fantasy_points: Number(points),
      projection_source_label: 'Fixture', projection_fetched_at: '2025-02-10T10:00:00Z', projection_date: '2025-02-10', projection_is_fresh: true,
    })),
    lineups: [
      { member_id: 'home', player_id: 'guard', game_date: '2025-02-10', slot_type: 'PG', is_auto_set: false },
      { member_id: 'home', player_id: 'bench', game_date: '2025-02-10', slot_type: 'BE', is_auto_set: false },
      { member_id: 'away', player_id: 'center', game_date: '2025-02-10', slot_type: 'C', is_auto_set: false },
    ],
    templates: [{ slot_type: 'PG', slot_count: 1 }, { slot_type: 'C', slot_count: 1 }], automaticMembers: [], previous: null,
  }
}

Deno.test('manual starters control the forecast; bench, taxi and IR cannot leak into automatic slots', () => {
  const context = fixture()
  assert.deepEqual(computeForecast(context).teams.map(team => team.projectedFinal), [130, 130])
  context.automaticMembers = ['home']
  assert.deepEqual(computeForecast(context).teams.map(team => team.projectedFinal), [150, 130])
  context.roster[1].is_on_taxi = true
  assert.deepEqual(computeForecast(context).teams.map(team => team.projectedFinal), [130, 130])
  context.roster[1].is_on_taxi = false
  context.roster[1].is_on_ir = true
  assert.deepEqual(computeForecast(context).teams.map(team => team.projectedFinal), [130, 130])
})

for (const position of ['G', 'F']) {
  Deno.test(`automatic forecasts count a scheduled ${position}-only player only in ${position} or UTIL`, () => {
    const context = fixture()
    context.automaticMembers = ['home']
    context.lineups = []
    context.roster = [{ ...context.roster[0], eligible_positions: [position] }]
    for (const slot of ['PG', 'SG', 'SF', 'PF', 'C', 'G', 'F', 'UTIL']) {
      context.templates = [{ slot_type: slot, slot_count: 1 }]
      const forecast = computeForecast(context)
      const eligible = slot === position || slot === 'UTIL'
      assert.deepEqual(forecast.games.map(game => game.playerId), eligible ? [context.roster[0].player_id] : [], slot)
      assert.equal(forecast.teams[0].remainingGames, eligible ? 1 : 0, slot)
      assert.equal(forecast.teams[0].projectedFinal, eligible ? 130 : 100, slot)
    }
  })
}

Deno.test('automatic lineups preserve locked players and live points use only remaining game time', () => {
  const context = fixture()
  context.previous = computeForecast(context)
  context.observedAt = '2025-02-11T01:00:00Z'
  context.automaticMembers = ['home', 'away']
  context.games[0].status = 'InProgress'
  context.games[0].live_scoreboard_elapsed_seconds = 1440
  context.projections.forEach(row => { row.projection_fantasy_points = 1000 })
  const result = computeForecast(context)
  assert.deepEqual(result.teams.map(team => team.projectedFinal), [115, 110])
  assert.deepEqual(result.games.map(game => game.playerId), ['guard', 'center'])
  context.games[0].status = 'Final'
  assert.deepEqual(computeForecast(context).teams.map(team => team.projectedFinal), [100, 90])
})

Deno.test('future, stale, mismatched and absent inputs keep numeric limited estimates', () => {
  for (const change of [
    (context: ForecastContext) => { context.projections[0].projection_fetched_at = '2025-02-12T00:00:00Z' },
    (context: ForecastContext) => { context.projections[0].projection_is_fresh = false },
    (context: ForecastContext) => { context.projections[0].projection_date = '2025-02-12' },
    (context: ForecastContext) => { context.games[0].status = 'InProgress' },
  ]) {
    const context = fixture()
    change(context)
    const result = computeForecast(context)
    assert.notEqual(result.status, 'available')
    assert.ok(result.teams.every(team => Number.isFinite(team.winProbability)))
    assert.ok(result.teams.every(team => Number.isFinite(team.projectedFinal)))
  }
})

Deno.test('known unavailable players cannot be selected by automatic lineups', () => {
  const context = fixture()
  context.automaticMembers = ['home']
  context.roster[1].injury_status = 'Out'
  assert.deepEqual(computeForecast(context).games.map(game => game.playerId), ['guard', 'center'])
  context.roster[0].injury_status = 'IR'
  assert.deepEqual(computeForecast(context).teams.map(team => team.remainingGames), [0, 1])
})

Deno.test('missing projections use the season average before and after tipoff, and zero without one', () => {
  for (const scenario of ['pregame', 'live', 'zero', 'mixed']) {
    const context = fixture()
    context.seasonAverages = [{ player_id: 'guard', avg_fantasy_points: 24 }, { player_id: 'center', avg_fantasy_points: 20 }]
    context.projections = scenario === 'mixed' ? context.projections.filter(row => row.player_id === 'center') : []
    if (scenario === 'live') {
      context.games[0].status = 'InProgress'
      context.games[0].live_stats_elapsed_seconds = 1440
    }
    if (scenario === 'zero') context.seasonAverages = []
    const result = computeForecast(context)
    assert.equal(result.status, 'limited')
    assert.deepEqual(result.teams.map(team => team.projectedFinal), scenario === 'live' ? [112, 100]
      : scenario === 'zero' ? [100, 90] : scenario === 'mixed' ? [124, 130] : [124, 110])
    assert.ok(result.teams.every(team => Number.isFinite(team.winProbability)))
    assert.equal(result.games.filter(game => game.source?.endsWith('estimate')).length, scenario === 'mixed' ? 1 : 2)
  }
})

Deno.test('a started game recovers a fresh projection and freezes it on later reads', () => {
  const context = fixture()
  context.games[0].status = 'InProgress'
  context.games[0].live_stats_elapsed_seconds = 1440
  const result = computeForecast(context)
  assert.deepEqual(result.teams.map(team => team.projectedFinal), [115, 110])
  assert.equal(result.status, 'limited')
  assert.ok(result.missingInputs.includes('Projection substituted: guard:game'))
  context.previous = result
  context.projections.forEach(row => { row.projection_fantasy_points = 1000 })
  const next = computeForecast(context)
  assert.deepEqual(next.teams.map(team => team.projectedFinal), [115, 110])
  assert.equal(next.status, 'limited')
})

Deno.test('a started game without a frozen value or row freezes the season average, then zero', () => {
  const context = fixture()
  context.games[0].status = 'InProgress'
  context.games[0].live_stats_elapsed_seconds = 1440
  context.projections = []
  context.seasonAverages = [{ player_id: 'guard', avg_fantasy_points: 30 }, { player_id: 'center', avg_fantasy_points: 30 }]
  const first = computeForecast(context)
  assert.deepEqual(first.teams.map(team => team.projectedFinal), [115, 105])
  assert.ok(first.missingInputs.includes('Projection substituted: guard:game'))
  context.previous = first
  context.seasonAverages.forEach(row => { row.avg_fantasy_points = 100 })
  assert.deepEqual(computeForecast(context).teams.map(team => team.projectedFinal), [115, 105])
  context.previous = null
  assert.deepEqual(computeForecast(context).teams.map(team => team.projectedFinal), [150, 140])
  context.seasonAverages = []
  const result = computeForecast(context)
  assert.deepEqual(result.teams.map(team => team.projectedFinal), [100, 90])
  assert.ok(result.teams.every(team => Number.isFinite(team.winProbability)))
  assert.equal(result.status, 'limited')
})

// From the 2025-26 held-out replays: this blend and spread beat the provider's own
// number and each player's 30-game scoring variance (scripts/backtest/forecasts/README.md).
Deno.test('expected points lean on the season average only where a dated archive tested it', () => {
  const context = fixture()
  context.seasonAverages = [{ player_id: 'guard', avg_fantasy_points: 20 }]
  const final = (source: string, points: number) => {
    Object.assign(context.projections[0], { projection_source_label: source, projection_fantasy_points: points })
    const { teams, games } = computeForecast(context)
    assert.equal(games[0].projection, points)
    return teams[0].projectedFinal
  }
  assert.equal(final('Sleeper (RotoWire)', 40), 134)
  assert.equal(final('Internal Projection', 40), 134)
  assert.equal(final('FantasyPros Daily', 40), 140)
  assert.equal(final('Sleeper (RotoWire)', 0), 100)
  context.seasonAverages = []
  assert.equal(final('Sleeper (RotoWire)', 40), 140)
})

Deno.test('automatic lineups still start the player with the higher provider projection', () => {
  const context = fixture()
  context.automaticMembers = ['home']
  context.projections.forEach(row => { row.projection_source_label = 'Sleeper (RotoWire)' })
  context.seasonAverages = [{ player_id: 'guard', avg_fantasy_points: 100 }, { player_id: 'bench', avg_fantasy_points: 0 }]
  assert.deepEqual(computeForecast(context).games.map(game => game.playerId), ['bench', 'center'])
})

Deno.test('the odds spread follows the rosters’ scoring level and the days left', () => {
  const context = fixture()
  context.projections[2].projection_fantasy_points = 30
  context.seasonAverages = [['guard', 20], ['bench', 40], ['center', 30], ['stash', 900]].map(([player, points]) =>
    ({ player_id: String(player), avg_fantasy_points: Number(points) }))
  context.roster.push({ ...context.roster[1], player_id: 'stash', is_on_taxi: true })
  const near = (expected: number) => {
    const [home, away] = computeForecast(context).teams.map(team => team.winProbability!)
    assert.ok(Math.abs(home - expected) < 1e-6, String(home))
    assert.equal(home + away, 1)
  }
  // Ten points ahead with two starts left. Each start: (0.5 × 30)² × (1 + 0.2 × 6 days) = 495.
  near(0.624690)
  // Before anyone has a season average, the week's 30-point projections set the same level.
  context.seasonAverages = []
  near(0.624690)
  // Halftime on the closing day leaves half of each start: 2 × 225 / 2, from the full projections.
  context.weekEnd = context.today
  context.games[0].status = 'InProgress'
  context.games[0].live_stats_elapsed_seconds = 1440
  near(0.747507)
})

Deno.test('the odds stay open when the only season averages so far are zero or negative', () => {
  const context = fixture()
  context.projections[0].projection_fantasy_points = 30
  context.projections[2].projection_fantasy_points = 30
  // One opening-night line of no points, then one below zero. The level comes from the
  // two 30-point projections instead: ten points ahead, as in the spread test above.
  for (const average of [0, -4]) {
    context.seasonAverages = [{ player_id: 'bench', avg_fantasy_points: average }]
    const home = computeForecast(context).teams[0].winProbability!
    assert.ok(Math.abs(home - 0.624690) < 1e-6, `${average}: ${home}`)
  }
})

Deno.test('a game still running after the last day keeps the closing-day spread', () => {
  const context = fixture()
  context.projections[2].projection_fantasy_points = 30
  context.games[0].status = 'InProgress'
  context.games[0].live_stats_elapsed_seconds = 1440
  context.weekEnd = '2025-02-10'
  // Ten points ahead with half of two 30-point starts left: 2 × 225 / 2.
  for (const today of ['2025-02-10', '2025-02-11', '2025-02-16']) {
    const home = computeForecast({ ...context, today }).teams[0].winProbability!
    assert.ok(Math.abs(home - 0.747507) < 1e-6, `${today}: ${home}`)
  }
})

Deno.test('packed forecast inputs preserve manual, automatic and frozen projections', async()=>{
  const {readForecastContext}=await import('./wire.ts')
  for(const automatic of [[],['home','away']]) {
    const input=fixture();input.automaticMembers=automatic
    input.previous=computeForecast(input)
    input.games[0].status='InProgress';input.games[0].live_stats_elapsed_seconds=1400
    const packed={...input,wireVersion:1,
      teams:input.teams.map(r=>[r.memberId,r.currentPoints]),
      roster:input.roster.map(r=>[r.member_id,r.player_id,r.is_on_ir,r.is_on_taxi,r.nba_team,r.eligible_positions,r.injury_status]),
      games:input.games.map(r=>[r.id,r.game_date,r.home_team,r.away_team,r.status,r.game_time,r.started_at,r.live_scoreboard_elapsed_seconds,r.live_stats_elapsed_seconds]),
      // Databases before 20270115094000 still send scoring history, which the worker ignores.
      history:[['guard',[10,20,30,40,50]]],
      projections:input.projections.map(r=>[r.requested_date,r.player_id,r.projection_fantasy_points,r.projection_source_label,r.projection_fetched_at,r.projection_date,r.projection_is_fresh]),
      lineups:input.lineups.map(r=>[r.member_id,r.player_id,r.game_date,r.slot_type,r.is_auto_set]),
      templates:input.templates.map(r=>[r.slot_type,r.slot_count]),seasonAverages:[],
      previous:input.previous.games!.map(r=>[r.playerId,r.gameId,r.projection,r.source,r.sourceAt,r.substituted??null])}
    assert.deepEqual(computeForecast(readForecastContext(packed)),computeForecast(input))
    assert.throws(()=>readForecastContext({...packed,roster:[[1]]}),/wire rows/)
    assert.throws(()=>readForecastContext({...packed,wireVersion:2}),/wire version/)
  }
})

Deno.test('terminal schedules need no remaining player forecasts', () => {
  for (const automaticMembers of [[], ['home', 'away']]) {
    const input = fixture()
    input.automaticMembers = automaticMembers
    input.previous = computeForecast(input)
    input.games[0].status = 'Final'
    const lean = { ...input, roster: [], projections: [], lineups: [], templates: [], seasonAverages: [], previous: null }
    assert.deepEqual(computeForecast(lean), computeForecast(input))
  }
})

Deno.test('a locked starter belongs to the saved team only for that game, even after a transfer or drop', () => {
  for (const automaticMembers of [[], ['home', 'away']]) {
    const context = fixture()
    context.lineups = [context.lineups[0]]
    context.previous = computeForecast(context)
    context.automaticMembers = automaticMembers
    const [live] = context.games
    const next = '2025-02-11'
    const [starter, replacement] = context.roster
    const later = { ...live, id: 'later', home_team: 'MIA', away_team: 'ORL' }
    context.games.push(later, { ...live, id: 'next', game_date: next, game_time: '2025-02-12T01:00:00Z' })
    Object.assign(live, { status: 'InProgress', live_stats_elapsed_seconds: 1440 })
    context.projections.push({ ...context.projections[0], requested_date: next, projection_date: next, projection_fantasy_points: 42 })
    context.projections[0].projection_fantasy_points = 999
    context.roster = [{ ...starter, member_id: 'away' }, { ...replacement, nba_team: 'MIA' }]
    context.lineups.push({ ...context.lineups[0], member_id: 'away', game_date: next })
    const result = computeForecast(context)
    assert.deepEqual(result.games.map(g => [g.gameId, g.memberId, g.projection]), [['game', 'home', 30], ['next', 'away', 42]])
    assert.deepEqual(result.teams.map(t => t.projectedFinal), [115, 132])
    assert.equal(result.games[0].sourceAt, context.previous.games![0].sourceAt)
    context.roster.shift()
    context.lineups.pop()
    const dropped = { ...context, departedPlayers: [{ player_id: 'guard', nba_team: 'BOS' }] }
    for (const today of [context.today, next]) {
      const forecast = computeForecast({ ...dropped, today })
      assert.deepEqual(forecast.games, [result.games[0]])
      assert.deepEqual(forecast.missingInputs, [])
    }
    live.status = 'Final'
    assert.deepEqual(computeForecast(dropped).games, [])
  }
})

Deno.test('automatic forecasts honor Start and Bench only for that member and date, including legal fallbacks', () => {
  const context = fixture()
  context.automaticMembers = ['home']
  context.projections[0].projection_fantasy_points = 10
  const high = { member_id: 'home', player_id: 'bench', game_date: context.today, pin: 'bench' as const }
  const home = () => computeForecast(context).games.filter(game => game.memberId === 'home').map(game => game.playerId)
  context.roster[0].eligible_positions = []
  context.lineupPins = [high]
  context.pinPositions = { guard: 'PG' }
  assert.deepEqual(home(), ['guard'])
  context.roster[0].nba_team = null
  assert.deepEqual(home(), [])
  context.roster[0].is_on_ir = true
  assert.deepEqual(home(), ['bench'])
  context.roster[0].is_on_ir = false
  context.roster[0].nba_team = 'BOS'
  context.lineupPins = [{ ...high, member_id: 'away' }, { ...high, game_date: '2025-02-11' }]
  assert.deepEqual(home(), ['bench'])
  context.lineupPins = [{ ...high, player_id: 'guard', pin: 'start' }]
  assert.deepEqual(home(), ['guard'])
  context.roster[0].injury_status = 'Out'
  assert.deepEqual(home(), ['bench'])
  context.automaticMembers = []
  assert.deepEqual(home(), ['guard'])
})
