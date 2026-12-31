import { estimateMatchup, type ForecastGame } from '../_shared/matchupForecast.ts'
import { chooseAutoSetAssignments } from '../_shared/autoSetAssignments.ts'
import { chooseBestAssignments } from '../_shared/lineupAssignments.ts'

type Game = {
  id: string
  game_date: string
  home_team: string
  away_team: string
  status: string
  game_time: string | null
  started_at: string | null
  live_scoreboard_elapsed_seconds: number | null
  live_stats_elapsed_seconds: number | null
}
type Player = {
  member_id: string
  player_id: string
  is_on_ir: boolean
  is_on_taxi: boolean
  nba_team: string | null
  eligible_positions: string[] | null
  injury_status: string | null
}
type ForecastPlayer = Pick<Player, 'player_id' | 'nba_team'>
type Projection = {
  requested_date: string
  player_id: string
  projection_fantasy_points: number | null
  projection_source_label: string | null
  projection_fetched_at: string | null
  projection_date: string | null
  projection_is_fresh: boolean | null
}
type ForecastGameDetail = {
  gameId: string
  playerId: string
  memberId: string
  date: string
  projection: number | null
  source: string | null
  sourceAt: string | null
  remainingFraction: number | null
  substituted?: boolean
}
export type ForecastContext = {
  matchupId: string
  observedAt: string
  today: string
  weekEnd: string
  isFinalized: boolean
  teams: { memberId: string; currentPoints: number }[]
  roster: Player[]
  departedPlayers?: ForecastPlayer[]
  games: Game[]
  seasonAverages?: { player_id: string; avg_fantasy_points: number | null }[]
  projections: Projection[]
  lineups: { member_id: string; player_id: string; game_date: string; slot_type: string; is_auto_set: boolean }[]
  templates: { slot_type: string; slot_count: number }[]
  automaticMembers: string[]
  pinPositions?: Record<string, string>
  lineupPins?: { member_id: string; player_id: string; game_date: string; pin: 'start' | 'bench' }[]
  previous: { games?: ForecastGameDetail[] } | null
}

function started(game: Game, now: number) {
  return game.status === 'InProgress' || game.status === 'Final' ||
    game.started_at !== null && Date.parse(game.started_at) <= now ||
    game.game_time !== null && Date.parse(game.game_time) <= now
}

function remaining(game: Game): number | null {
  if (game.status === 'Final') return 0
  if (game.status !== 'InProgress') return 1
  const elapsed = Math.max(game.live_scoreboard_elapsed_seconds ?? -1, game.live_stats_elapsed_seconds ?? -1)
  if (elapsed < 0) return null
  const duration = elapsed < 2880 ? 2880 : 2880 + (Math.floor((elapsed - 2880) / 300) + 1) * 300
  return Math.max(0, (duration - elapsed) / 2880)
}

// Chosen on the 2021-22 to 2023-24 seasons, then checked on later seasons and
// other scoring systems: scripts/backtest/forecasts/README.md has the replay.
const START_SPREAD = 0.5
const VARIANCE_PER_DAY_LEFT = 0.2
const PROJECTION_WEIGHT = 0.7
// FantasyPros has no dated archive to test a blend against, so its values stand alone.
const BLENDED_SOURCES = new Set(['Sleeper (RotoWire)', 'Internal Projection'])

const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0

export function computeForecast(context: ForecastContext) {
  const now = Date.parse(context.observedAt)
  if (!Number.isFinite(now)) throw new Error('Forecast observation time is invalid.')
  const missing = new Set<string>()
  const starterByDate = new Map<string, string>()
  const players = new Map<string, ForecastPlayer>(context.roster.map(player => [player.player_id, player]))
  for (const player of context.departedPlayers ?? []) players.set(player.player_id, player)
  const gameDetails: ForecastGameDetail[] = []
  const estimates: ForecastGame[] = []
  // The last night's games can still be running after midnight, when the week has ended.
  const daysLeft = Math.max(0, (Date.parse(context.weekEnd) - Date.parse(context.today)) / 86_400_000)
  const startedGames = new Set(context.games.filter(game => started(game, now)))
  const gamesByTeam = new Map<string, Game[]>()
  for (const game of context.games) {
    for (const team of [game.home_team, game.away_team]) {
      const games = gamesByTeam.get(team)
      if (games) games.push(game)
      else gamesByTeam.set(team, [game])
    }
  }
  const averages = new Map((context.seasonAverages ?? []).flatMap(({ player_id, avg_fantasy_points: average }) =>
    average != null && Number.isFinite(average) ? [[player_id, average] as const] : []))
  const previous = new Map((context.previous?.games ?? []).map(row => [`${row.playerId}:${row.gameId}`, row]))
  const projections = new Map(context.projections.map(row => [`${row.player_id}:${row.requested_date}`, row]))
  const playerGame = (player: ForecastPlayer, date: string) => gamesByTeam.get(player.nba_team ?? '')?.find(game => game.game_date === date)
  const projectionFor = (player: ForecastPlayer, game: Game) => {
    const isStarted = startedGames.has(game)
    const frozen = previous.get(`${player.player_id}:${game.id}`)
    if (isStarted && frozen?.projection != null && Number.isFinite(frozen.projection)) return frozen
    const row = projections.get(`${player.player_id}:${game.game_date}`)
    if (row?.projection_fantasy_points != null && Number.isFinite(row.projection_fantasy_points) &&
      row.projection_date === game.game_date && row.projection_is_fresh &&
      (row.projection_fetched_at === null || Date.parse(row.projection_fetched_at) <= now)) {
      return { projection: row.projection_fantasy_points, source: row.projection_source_label, sourceAt: row.projection_fetched_at, substituted: isStarted }
    }
    const average = averages.get(player.player_id)
    return { projection: average ?? 0, source: average === undefined ? 'Zero estimate' : 'Season average estimate',
      sourceAt: null, substituted: isStarted }
  }
  const dates = new Set(context.games.map(game => game.game_date))
  for (const team of context.teams) {
    const automatic = context.automaticMembers.includes(team.memberId)
    const roster = context.roster.filter(row => row.member_id === team.memberId && (!automatic || !row.is_on_ir && !row.is_on_taxi))
    for (const date of dates) {
      const saved = context.lineups.filter(row => row.member_id === team.memberId && row.game_date === date)
      // A locked slot belongs to its saved lineup, not to the player's next roster.
      const fixed = saved.filter(row => {
        const player = players.get(row.player_id)
        const game = player && playerGame(player, date)
        return game && (startedGames.has(game) || !automatic && roster.some(current => current.player_id === row.player_id))
      })
      for (const row of fixed) {
        if (!['BE', 'IR'].includes(row.slot_type)) starterByDate.set(`${row.player_id}:${date}`, team.memberId)
      }
      if (!automatic) continue
      const pins = new Map(context.lineupPins?.filter(pin => pin.member_id === team.memberId && pin.game_date === date)
        .map(pin => [pin.player_id, pin.pin]))
      const slots = context.templates.flatMap(template => Array.from({ length: Math.max(0,
        template.slot_count - fixed.filter(row => row.slot_type === template.slot_type).length,
      ) }, () => template.slot_type))
      const candidates = roster.flatMap(player => {
        const game = playerGame(player, date)
        if (game && startedGames.has(game)) return []
        const injury = player.injury_status?.toLowerCase() ?? ''
        // Only the pin solver uses the optimizer's primary-position fallback. Keep unpinned dates unchanged.
        const fallback = pins.size ? context.pinPositions?.[player.player_id] : undefined
        return [{ playerId: player.player_id, eligiblePositions: fallback ? [fallback] : player.eligible_positions ?? [],
          lineupPin: pins.get(player.player_id), hasGame: !!game, gameTime: game?.game_time ?? game?.started_at,
          projected: game ? projectionFor(player, game).projection ?? 0 : 0,
          avoidInLineup: injury === 'out' || injury.startsWith('ir') }]
      })
      // Bench is a last resort, not an exclusion. Even an idle replacement outranks it,
      // but an idle or unavailable assignment contributes no projected start.
      const assignments = pins.size
        ? chooseAutoSetAssignments(slots, candidates, player => player.hasGame,
          saved.map(row => ({ playerId: row.player_id, slotType: row.slot_type })))
        : chooseBestAssignments(slots, candidates, player => player.hasGame, 'projection')
      for (const { playerId } of assignments) {
        if (candidates.some(player => player.playerId === playerId && player.hasGame && !player.avoidInLineup)) {
          starterByDate.set(`${playerId}:${date}`, team.memberId)
        }
      }
    }
  }
  for (const player of players.values()) {
    for (const game of gamesByTeam.get(player.nba_team ?? '') ?? []) {
      const memberId = starterByDate.get(`${player.player_id}:${game.game_date}`)
      if (!memberId || game.status === 'Final') continue
      const fraction = remaining(game)
      const projection = projectionFor(player, game)
      if (projection.substituted || projection.source?.endsWith('estimate')) missing.add(`Projection substituted: ${player.player_id}:${game.id}`)
      if (fraction === null) missing.add(`Live progress unavailable: ${game.id}`)
      if (game.status !== 'InProgress' && startedGames.has(game)) missing.add(`Game status unavailable: ${game.id}`)
      gameDetails.push({ gameId: game.id, playerId: player.player_id, memberId,
        date: game.game_date, projection: projection?.projection ?? null, source: projection?.source ?? null,
        sourceAt: projection?.sourceAt ?? null, remainingFraction: fraction,
        ...(projection.substituted ? { substituted: true } : {}) })
      const points = projection.projection!
      const average = averages.get(player.player_id)
      const expected = points > 0 && average !== undefined && BLENDED_SOURCES.has(projection.source ?? '')
        ? PROJECTION_WEIGHT * points + (1 - PROJECTION_WEIGHT) * average : points
      estimates.push({ gameId: game.id, playerId: player.player_id, memberId,
        expectedPoints: expected * (fraction ?? 1), variance: fraction ?? 0, completed: false, eligible: true })
    }
  }
  // The spread of one start follows the league's scoring scale: what the two rosters
  // average, or this week's projections until those averages show any scoring.
  const taxi = new Set(context.roster.filter(player => player.is_on_taxi).map(player => player.player_id))
  const scored = mean([...averages].filter(([id]) => !taxi.has(id)).map(([, average]) => average))
  const level = scored > 0 ? scored : mean(gameDetails.map(game => game.projection!).filter(points => points > 0))
  const startVariance = (START_SPREAD * level) ** 2 * (1 + VARIANCE_PER_DAY_LEFT * daysLeft)
  for (const game of estimates) game.variance! *= startVariance
  if (!context.isFinalized && context.today <= context.weekEnd && context.games.length === 0) missing.add('Schedule unavailable')
  const estimate = estimateMatchup(context.teams, estimates)
  return { ...estimate, modelVersion: 'league-spread-v3',
    status: missing.size ? 'limited' as const : estimate.status, missingInputs: [...missing].sort(), games: gameDetails,
    lineupBasis: 'Saved lineups and enabled automatic lineups' }
}
