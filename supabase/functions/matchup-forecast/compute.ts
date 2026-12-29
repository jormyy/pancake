import { estimateMatchup, sampleScoringVariation, type ForecastGame } from '../_shared/matchupForecast.ts'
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
  games: Game[]
  seasonAverages?: { player_id: string; avg_fantasy_points: number | null }[]
  history: { player_id: string; scores: number[] }[]
  projections: Projection[]
  lineups: { member_id: string; player_id: string; game_date: string; slot_type: string; is_auto_set: boolean }[]
  templates: { slot_type: string; slot_count: number }[]
  automaticMembers: string[]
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

// Index by days after today, not weekday: a short week can end on any day.
// These minimize development log loss on saved season-average starts. No fit
// beyond seven days, or for provider, live or missing estimates.
const SEASON_VARIANCE_BY_DAYS_LEFT = [1.5, 2, 2.5, 2.5, 3, 3, 4]

export function computeForecast(context: ForecastContext) {
  const now = Date.parse(context.observedAt)
  if (!Number.isFinite(now)) throw new Error('Forecast observation time is invalid.')
  const missing = new Set<string>()
  const eligible = new Set<string>()
  const gameDetails: ForecastGameDetail[] = []
  const estimates: ForecastGame[] = []
  const daysLeft = (Date.parse(context.weekEnd) - Date.parse(context.today)) / 86_400_000
  const seasonScale = SEASON_VARIANCE_BY_DAYS_LEFT[daysLeft] ?? 1
  let calibrated = false
  const startedGames = new Set(context.games.filter(game => started(game, now)))
  const gamesByTeam = new Map<string, Game[]>()
  for (const game of context.games) {
    for (const team of [game.home_team, game.away_team]) {
      const games = gamesByTeam.get(team)
      if (games) games.push(game)
      else gamesByTeam.set(team, [game])
    }
  }
  const history = new Map(context.history.map(row => [row.player_id, sampleScoringVariation(row.scores)]))
  const averages = new Map((context.seasonAverages ?? []).map(row => [row.player_id, row.avg_fantasy_points]))
  const previous = new Map((context.previous?.games ?? []).map(row => [`${row.playerId}:${row.gameId}`, row]))
  const projections = new Map(context.projections.map(row => [`${row.player_id}:${row.requested_date}`, row]))
  const playerGame = (player: Player, date: string) => gamesByTeam.get(player.nba_team ?? '')?.find(game => game.game_date === date)
  const projectionFor = (player: Player, game: Game) => {
    const isStarted = startedGames.has(game)
    const frozen = previous.get(`${player.player_id}:${game.id}`)
    if (isStarted && frozen?.projection != null && Number.isFinite(frozen.projection)) return frozen
    const row = projections.get(`${player.player_id}:${game.game_date}`)
    if (row?.projection_fantasy_points != null && Number.isFinite(row.projection_fantasy_points) &&
      row.projection_date === game.game_date && row.projection_is_fresh &&
      (row.projection_fetched_at === null || Date.parse(row.projection_fetched_at) <= now)) {
      return { projection: row.projection_fantasy_points, source: row.projection_source_label, sourceAt: row.projection_fetched_at, substituted: isStarted }
    }
    if (isStarted) {
      const scores = context.history.find(row => row.player_id === player.player_id)?.scores ?? []
      const mean = scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : 0
      return { projection: mean, source: scores.length ? 'Recent games' : 'Zero estimate', sourceAt: null, substituted: true }
    }
    const average = averages.get(player.player_id)
    return average != null && Number.isFinite(average)
      ? { projection: average, source: 'Season average estimate', sourceAt: null }
      : { projection: 0, source: 'Zero estimate', sourceAt: null }
  }
  for (const team of context.teams) {
    if (!context.automaticMembers.includes(team.memberId)) {
      for (const row of context.lineups) {
        if (row.member_id === team.memberId && row.slot_type !== 'BE' && row.slot_type !== 'IR') {
          eligible.add(`${row.player_id}:${row.game_date}`)
        }
      }
      continue
    }
    const roster = context.roster.filter(row => row.member_id === team.memberId && !row.is_on_ir && !row.is_on_taxi)
    for (const date of new Set(context.games.map(game => game.game_date))) {
      const fixed = context.lineups.filter(row => {
        if (row.member_id !== team.memberId || row.game_date !== date) return false
        const player = roster.find(player => player.player_id === row.player_id)
        const game = player && playerGame(player, date)
        return game && startedGames.has(game)
      })
      for (const row of fixed) if (!['BE', 'IR'].includes(row.slot_type)) eligible.add(`${row.player_id}:${date}`)
      const occupied = new Set(fixed.map(row => row.player_id))
      const slots = context.templates.flatMap(template => Array.from({ length: Math.max(0,
        template.slot_count - fixed.filter(row => row.slot_type === template.slot_type).length,
      ) }, () => template.slot_type))
      const players = roster.flatMap(player => {
        const game = playerGame(player, date)
        const injury = player.injury_status?.toLowerCase() ?? ''
        if (!game || occupied.has(player.player_id) || startedGames.has(game) || injury === 'out' || injury.startsWith('ir')) return []
        const projection = projectionFor(player, game)
        if (projection?.projection === null || !projection) missing.add(`Lineup projection unavailable: ${player.player_id}`)
        return [{ playerId: player.player_id, eligiblePositions: player.eligible_positions ?? [],
          projected: projection?.projection ?? 0, avoidInLineup: false }]
      })
      for (const assignment of chooseBestAssignments(slots, players, () => true, 'projection')) eligible.add(`${assignment.playerId}:${date}`)
    }
  }
  for (const player of context.roster) {
    for (const game of gamesByTeam.get(player.nba_team ?? '') ?? []) {
      if (!eligible.has(`${player.player_id}:${game.game_date}`) || game.status === 'Final') continue
      const fraction = remaining(game)
      const projection = projectionFor(player, game)
      const variation = history.get(player.player_id)
      if (projection.substituted || projection.source?.endsWith('estimate') || projection.source === 'Recent games') missing.add(`Projection substituted: ${player.player_id}:${game.id}`)
      if (!variation) missing.add(`Scoring history unavailable: ${player.player_id}`)
      if (fraction === null) missing.add(`Live progress unavailable: ${game.id}`)
      if (game.status !== 'InProgress' && startedGames.has(game)) missing.add(`Game status unavailable: ${game.id}`)
      gameDetails.push({ gameId: game.id, playerId: player.player_id, memberId: player.member_id,
        date: game.game_date, projection: projection?.projection ?? null, source: projection?.source ?? null,
        sourceAt: projection?.sourceAt ?? null, remainingFraction: fraction,
        ...(projection.substituted ? { substituted: true } : {}) })
      // Played-game variance alone misses absences and repeated errors in season
      // averages. The historical sweep covers pre-tip season estimates only.
      let variance = variation && fraction !== null ? variation.variance * fraction : 0
      if (variance > 0 && seasonScale !== 1 && !startedGames.has(game) &&
        (projection.source === 'Season Avg' || projection.source === 'Season average estimate')) {
        variance *= seasonScale
        calibrated = true
      }
      estimates.push({ gameId: game.id, playerId: player.player_id, memberId: player.member_id,
        expectedPoints: projection.projection! * (fraction ?? 1), variance, completed: false, eligible: true })
    }
  }
  if (!context.isFinalized && context.today <= context.weekEnd && context.games.length === 0) missing.add('Schedule unavailable')
  const estimate = estimateMatchup(context.teams, estimates)
  return { ...estimate, modelVersion: calibrated ? 'season-variance-v2' : estimate.modelVersion,
    status: missing.size ? 'limited' as const : estimate.status, missingInputs: [...missing].sort(), games: gameDetails,
    lineupBasis: 'Saved lineups and enabled automatic lineups' }
}
