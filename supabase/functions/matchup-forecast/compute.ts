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

function parseIsoMs(value: string): number {
  if (typeof value !== 'string') return NaN
  const len = value.length
  if ((len === 20 || len === 24) && value.charCodeAt(4) === 45 && value.charCodeAt(7) === 45 &&
    value.charCodeAt(10) === 84 && value.charCodeAt(13) === 58 && value.charCodeAt(16) === 58 &&
    value.charCodeAt(len - 1) === 90 && (len === 20 || value.charCodeAt(19) === 46)) {
    const d0 = value.charCodeAt(0) - 48, d1 = value.charCodeAt(1) - 48, d2 = value.charCodeAt(2) - 48, d3 = value.charCodeAt(3) - 48
    const d5 = value.charCodeAt(5) - 48, d6 = value.charCodeAt(6) - 48
    const d8 = value.charCodeAt(8) - 48, d9 = value.charCodeAt(9) - 48
    const d11 = value.charCodeAt(11) - 48, d12 = value.charCodeAt(12) - 48
    const d14 = value.charCodeAt(14) - 48, d15 = value.charCodeAt(15) - 48
    const d17 = value.charCodeAt(17) - 48, d18 = value.charCodeAt(18) - 48
    let d20 = 0, d21 = 0, d22 = 0
    if (len === 24) {
      d20 = value.charCodeAt(20) - 48; d21 = value.charCodeAt(21) - 48; d22 = value.charCodeAt(22) - 48
    }
    if ((d0 | d1 | d2 | d3 | d5 | d6 | d8 | d9 | d11 | d12 | d14 | d15 | d17 | d18 | d20 | d21 | d22) >= 0 &&
      (((d0 + 6) | (d1 + 6) | (d2 + 6) | (d3 + 6) | (d5 + 6) | (d6 + 6) | (d8 + 6) | (d9 + 6) |
        (d11 + 6) | (d12 + 6) | (d14 + 6) | (d15 + 6) | (d17 + 6) | (d18 + 6) |
        (d20 + 6) | (d21 + 6) | (d22 + 6)) & ~15) === 0) {
      const y0 = d0 * 1000 + d1 * 100 + d2 * 10 + d3
      const mo = d5 * 10 + d6, d = d8 * 10 + d9
      const h = d11 * 10 + d12, mi = d14 * 10 + d15, s = d17 * 10 + d18
      const maxDay = mo === 2 ? ((y0 % 4 === 0 && (y0 % 100 !== 0 || y0 % 400 === 0)) ? 29 : 28)
        : (mo === 4 || mo === 6 || mo === 9 || mo === 11 ? 30 : 31)
      if (y0 >= 1970 && y0 <= 2999 && mo >= 1 && mo <= 12 && d >= 1 && d <= maxDay && h <= 23 && mi <= 59 && s <= 59) {
        const y = mo <= 2 ? y0 - 1 : y0
        const era = (y / 400) | 0
        const yoe = y - era * 400
        const doy = (((153 * (mo > 2 ? mo - 3 : mo + 9) + 2) / 5) | 0) + d - 1
        const doe = yoe * 365 + ((yoe / 4) | 0) - ((yoe / 100) | 0) + doy
        return (((era * 146097 + doe - 719468) * 86400 + h * 3600 + mi * 60 + s) * 1000) + (d20 * 100 + d21 * 10 + d22)
      }
    }
  }
  return Date.parse(value)
}

function started(game: Game, now: number) {
  return game.status === 'InProgress' || game.status === 'Final' ||
    game.started_at !== null && parseIsoMs(game.started_at) <= now ||
    game.game_time !== null && parseIsoMs(game.game_time) <= now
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

export function computeForecast(context: ForecastContext) {
  const now = parseIsoMs(context.observedAt)
  if (!Number.isFinite(now)) throw new Error('Forecast observation time is invalid.')
  const missing = new Set<string>()
  const players = new Map<string, ForecastPlayer>()
  const taxi = new Set<string>()
  const rosterByMember = new Map<string, Player[]>()
  const activeRosterByMember = new Map<string, Player[]>()
  const rosterIdsByMember = new Map<string, Set<string>>()
  const automaticSet = new Set(context.automaticMembers)

  for (let i = 0; i < context.roster.length; i++) {
    const player = context.roster[i]
    players.set(player.player_id, player)
    if (player.is_on_taxi) taxi.add(player.player_id)
    let teamRoster = rosterByMember.get(player.member_id)
    if (!teamRoster) { teamRoster = []; rosterByMember.set(player.member_id, teamRoster) }
    teamRoster.push(player)
    let teamIds = rosterIdsByMember.get(player.member_id)
    if (!teamIds) { teamIds = new Set(); rosterIdsByMember.set(player.member_id, teamIds) }
    teamIds.add(player.player_id)
    if (!player.is_on_ir && !player.is_on_taxi) {
      let activeRoster = activeRosterByMember.get(player.member_id)
      if (!activeRoster) { activeRoster = []; activeRosterByMember.set(player.member_id, activeRoster) }
      activeRoster.push(player)
    }
  }
  const departed = context.departedPlayers
  if (departed) {
    for (let i = 0; i < departed.length; i++) players.set(departed[i].player_id, departed[i])
  }

  const gameDetails: ForecastGameDetail[] = []
  const estimates: ForecastGame[] = []
  // The last night's games can still be running after midnight, when the week has ended.
  const daysLeft = Math.max(0, (Date.parse(context.weekEnd) - Date.parse(context.today)) / 86_400_000)
  const startedGames = new Set<Game>()
  const gamesByTeam = new Map<string, Game[]>()
  const gamesByDateTeam = new Map<string, Map<string, Game>>()
  for (let i = 0; i < context.games.length; i++) {
    const game = context.games[i]
    const date = game.game_date
    if (started(game, now)) startedGames.add(game)
    let byTeam = gamesByDateTeam.get(date)
    if (!byTeam) { byTeam = new Map(); gamesByDateTeam.set(date, byTeam) }
    const home = game.home_team
    let homeGames = gamesByTeam.get(home)
    if (homeGames) homeGames.push(game)
    else gamesByTeam.set(home, [game])
    if (!byTeam.has(home)) byTeam.set(home, game)

    const away = game.away_team
    let awayGames = gamesByTeam.get(away)
    if (awayGames) awayGames.push(game)
    else gamesByTeam.set(away, [game])
    if (!byTeam.has(away)) byTeam.set(away, game)
  }

  const averages = new Map<string, number>()
  let scoredSum = 0
  let scoredCount = 0
  const seasonAverages = context.seasonAverages
  if (seasonAverages) {
    for (let i = 0; i < seasonAverages.length; i++) {
      const row = seasonAverages[i]
      if (row.avg_fantasy_points != null && Number.isFinite(row.avg_fantasy_points)) {
        averages.set(row.player_id, row.avg_fantasy_points)
      }
    }
    for (const [id, average] of averages) {
      if (!taxi.has(id)) {
        scoredSum += average
        scoredCount++
      }
    }
  }

  const previous = new Map<string, ForecastGameDetail>()
  const prevGames = context.previous?.games
  if (prevGames) {
    for (let i = 0; i < prevGames.length; i++) {
      const row = prevGames[i]
      previous.set(`${row.playerId}:${row.gameId}`, row)
    }
  }

  // Last row per (requested_date, player_id) wins (matching new Map(entries)), then check freshness once.
  const rawProjByDate = new Map<string, Map<string, Projection>>()
  for (let i = 0; i < context.projections.length; i++) {
    const row = context.projections[i]
    let byPlayer = rawProjByDate.get(row.requested_date)
    if (!byPlayer) { byPlayer = new Map(); rawProjByDate.set(row.requested_date, byPlayer) }
    byPlayer.set(row.player_id, row)
  }
  const freshProjByDate = new Map<string, Map<string, { projection: number; source: string | null; sourceAt: string | null }>>()
  for (const [date, byPlayer] of rawProjByDate) {
    let freshMap: Map<string, { projection: number; source: string | null; sourceAt: string | null }> | null = null
    for (const [playerId, row] of byPlayer) {
      if (row.projection_fantasy_points != null && Number.isFinite(row.projection_fantasy_points) &&
        row.projection_date === date && row.projection_is_fresh &&
        (row.projection_fetched_at === null || parseIsoMs(row.projection_fetched_at) <= now)) {
        if (!freshMap) { freshMap = new Map(); freshProjByDate.set(date, freshMap) }
        freshMap.set(playerId, {
          projection: row.projection_fantasy_points,
          source: row.projection_source_label,
          sourceAt: row.projection_fetched_at,
        })
      }
    }
  }

  const lineupsByMemberDate = new Map<string, Map<string, ForecastContext['lineups']>>()
  for (let i = 0; i < context.lineups.length; i++) {
    const row = context.lineups[i]
    let byDate = lineupsByMemberDate.get(row.member_id)
    if (!byDate) { byDate = new Map(); lineupsByMemberDate.set(row.member_id, byDate) }
    let list = byDate.get(row.game_date)
    if (!list) { list = []; byDate.set(row.game_date, list) }
    list.push(row)
  }

  const pinsByMemberDate = new Map<string, Map<string, Map<string, 'start' | 'bench'>>>()
  if (context.lineupPins) {
    for (let i = 0; i < context.lineupPins.length; i++) {
      const pin = context.lineupPins[i]
      let byDate = pinsByMemberDate.get(pin.member_id)
      if (!byDate) { byDate = new Map(); pinsByMemberDate.set(pin.member_id, byDate) }
      let map = byDate.get(pin.game_date)
      if (!map) { map = new Map(); byDate.set(pin.game_date, map) }
      map.set(pin.player_id, pin.pin)
    }
  }

  const starterByDate = new Map<string, Map<string, string>>()
  const setStarter = (date: string, playerId: string, memberId: string) => {
    let byPlayer = starterByDate.get(date)
    if (!byPlayer) { byPlayer = new Map(); starterByDate.set(date, byPlayer) }
    byPlayer.set(playerId, memberId)
  }

  const projectionFor = (player: ForecastPlayer, game: Game) => {
    const isStarted = startedGames.has(game)
    if (isStarted && previous.size > 0) {
      const frozen = previous.get(`${player.player_id}:${game.id}`)
      if (frozen?.projection != null && Number.isFinite(frozen.projection)) return frozen
    }
    const fresh = freshProjByDate.get(game.game_date)?.get(player.player_id)
    if (fresh) return { projection: fresh.projection, source: fresh.source, sourceAt: fresh.sourceAt, substituted: isStarted }
    const average = averages.get(player.player_id)
    return { projection: average ?? 0, source: average === undefined ? 'Zero estimate' : 'Season average estimate',
      sourceAt: null, substituted: isStarted }
  }

  const EMPTY_LINEUPS: ForecastContext['lineups'] = []
  const EMPTY_ROSTER: Player[] = []
  const EMPTY_PINS = new Map<string, 'start' | 'bench'>()

  for (let ti = 0; ti < context.teams.length; ti++) {
    const team = context.teams[ti]
    const automatic = automaticSet.has(team.memberId)
    const roster = (automatic ? activeRosterByMember.get(team.memberId) : rosterByMember.get(team.memberId)) ?? EMPTY_ROSTER
    const rosterIds = rosterIdsByMember.get(team.memberId)
    const memberLineups = lineupsByMemberDate.get(team.memberId)
    const memberPins = pinsByMemberDate.get(team.memberId)
    for (const [date, dateGamesByTeam] of gamesByDateTeam) {
      const dateFreshProj = freshProjByDate.get(date)
      const saved = memberLineups?.get(date) ?? EMPTY_LINEUPS
      // A locked slot belongs to its saved lineup, not to the player's next roster.
      let fixedSlotCounts: Map<string, number> | null = null
      for (let i = 0; i < saved.length; i++) {
        const row = saved[i]
        const player = players.get(row.player_id)
        const game = player?.nba_team ? dateGamesByTeam?.get(player.nba_team) : undefined
        if (!game) continue
        if (startedGames.has(game) || (!automatic && rosterIds?.has(row.player_id))) {
          if (row.slot_type !== 'BE' && row.slot_type !== 'IR') setStarter(date, row.player_id, team.memberId)
          if (automatic) {
            if (!fixedSlotCounts) fixedSlotCounts = new Map()
            fixedSlotCounts.set(row.slot_type, (fixedSlotCounts.get(row.slot_type) ?? 0) + 1)
          }
        }
      }
      if (!automatic) continue
      const pins = memberPins?.get(date) ?? EMPTY_PINS
      const hasPins = pins.size > 0
      const slots: string[] = []
      for (let i = 0; i < context.templates.length; i++) {
        const template = context.templates[i]
        const remainingCount = template.slot_count - (fixedSlotCounts?.get(template.slot_type) ?? 0)
        for (let k = 0; k < remainingCount; k++) slots.push(template.slot_type)
      }
      const candidates: {
        playerId: string
        eligiblePositions: string[]
        lineupPin: 'start' | 'bench' | undefined
        hasGame: boolean
        gameTime: string | null | undefined
        projected: number
        avoidInLineup: boolean
      }[] = []
      const playingCandidateIds = new Set<string>()
      for (let i = 0; i < roster.length; i++) {
        const player = roster[i]
        const game = player.nba_team ? dateGamesByTeam?.get(player.nba_team) : undefined
        if (game && startedGames.has(game)) continue
        const injury = player.injury_status?.toLowerCase() ?? ''
        const avoidInLineup = injury === 'out' || injury.startsWith('ir')
        // Only the pin solver uses the optimizer's primary-position fallback. Keep unpinned dates unchanged.
        const fallback = hasPins ? context.pinPositions?.[player.player_id] : undefined
        const hasGame = !!game
        if (hasGame && !avoidInLineup) playingCandidateIds.add(player.player_id)
        const projected = game ? (dateFreshProj?.get(player.player_id)?.projection ?? averages.get(player.player_id) ?? 0) : 0
        candidates.push({
          playerId: player.player_id,
          eligiblePositions: fallback ? [fallback] : player.eligible_positions ?? [],
          lineupPin: hasPins ? pins.get(player.player_id) : undefined,
          hasGame,
          gameTime: game?.game_time ?? game?.started_at,
          projected,
          avoidInLineup,
        })
      }
      // Bench is a last resort, not an exclusion. Even an idle replacement outranks it,
      // but an idle or unavailable assignment contributes no projected start.
      const assignments = hasPins
        ? chooseAutoSetAssignments(slots, candidates, player => player.hasGame,
          saved.map(row => ({ playerId: row.player_id, slotType: row.slot_type })))
        : chooseBestAssignments(slots, candidates, player => player.hasGame, 'projection')
      for (let i = 0; i < assignments.length; i++) {
        const playerId = assignments[i].playerId
        if (playingCandidateIds.has(playerId)) setStarter(date, playerId, team.memberId)
      }
    }
  }

  let positiveProjSum = 0
  let positiveProjCount = 0
  for (const player of players.values()) {
    const teamGames = player.nba_team ? gamesByTeam.get(player.nba_team) : undefined
    if (!teamGames) continue
    for (let i = 0; i < teamGames.length; i++) {
      const game = teamGames[i]
      const memberId = starterByDate.get(game.game_date)?.get(player.player_id)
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
      if (points > 0) { positiveProjSum += points; positiveProjCount++ }
      const average = averages.get(player.player_id)
      const expected = points > 0 && average !== undefined && BLENDED_SOURCES.has(projection.source ?? '')
        ? PROJECTION_WEIGHT * points + (1 - PROJECTION_WEIGHT) * average : points
      estimates.push({ gameId: game.id, playerId: player.player_id, memberId,
        expectedPoints: expected * (fraction ?? 1), variance: fraction ?? 0, completed: false, eligible: true })
    }
  }
  // The spread of one start follows the league's scoring scale: what the two rosters
  // average, or this week's projections until those averages show any scoring.
  const scored = scoredCount > 0 ? scoredSum / scoredCount : 0
  const level = scored > 0 ? scored : (positiveProjCount > 0 ? positiveProjSum / positiveProjCount : 0)
  const startVariance = (START_SPREAD * level) ** 2 * (1 + VARIANCE_PER_DAY_LEFT * daysLeft)
  for (let i = 0; i < estimates.length; i++) estimates[i].variance! *= startVariance
  if (!context.isFinalized && context.today <= context.weekEnd && context.games.length === 0) missing.add('Schedule unavailable')
  const estimate = estimateMatchup(context.teams, estimates)
  return { ...estimate, modelVersion: 'league-spread-v3',
    status: missing.size ? 'limited' as const : estimate.status, missingInputs: [...missing].sort(), games: gameDetails,
    lineupBasis: 'Saved lineups and enabled automatic lineups' }
}
