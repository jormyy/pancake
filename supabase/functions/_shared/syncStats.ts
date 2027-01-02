import { saveLiveFeedSnapshot } from './liveFeed.ts'
import type { NBABoxScore } from './nba.ts'
import { gameElapsedSeconds, isPausedLiveGame, liveStatusText } from './gameProgress.ts'
import { assertGameUnambiguous } from './gameIdentity.ts'
import { supabase } from './supabase.ts'
import { fetchBoxScore, parseNBAMinutes, NBABoxScorePlayer } from './nba.ts'
import { errorMessage } from './responses.ts'
import { resolveCdnPlayers } from './playerResolver.ts'
import { resolvePlayerImports } from './playerImports.ts'
import { dateFromETDate } from './scoreShared.ts'
import { runBounded } from './runBounded.ts'
import type { Database } from './database.ts'
import type { CdnGamePlayer } from './cdnGameFetch.ts'

export type StatsSyncGame = Pick<
  Database['public']['Tables']['nba_games']['Row'],
  'id' | 'nba_game_id' | 'week_number' | 'season_year' | 'status'
> & Partial<Pick<Database['public']['Tables']['nba_games']['Row'], 'home_score' | 'away_score' | 'game_status_text'>>

const FINAL_STATS_RECHECK_MS = 30 * 60 * 1000
const FINAL_NUMERIC_STATS = [
  'assists', 'blocks', 'fieldGoalsAttempted', 'fieldGoalsMade', 'foulsPersonal',
  'freeThrowsAttempted', 'freeThrowsMade', 'plusMinusPoints', 'points',
  'reboundsDefensive', 'reboundsOffensive', 'reboundsTotal', 'steals',
  'threePointersAttempted', 'threePointersMade', 'turnovers',
] as const satisfies readonly (keyof NBABoxScorePlayer['statistics'])[]
type PlayerGameStatsInsert = Database['public']['Tables']['player_game_stats']['Insert']

function toETDate(date: Date): string {
  return date.toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
}

export async function syncStatsByDate(date: Date): Promise<number> {
  const dateStr = toETDate(date)
  console.log(`[sync-stats] Fetching stats for ${dateStr}...`)

  const isPast = dateStr < toETDate(new Date())
  const games = await statsGamesForDate(dateStr)
  if (!games?.length) {
    console.log(`[sync-stats] No completed/live games for ${dateStr}.`)
    return 0
  }

  let statCount = 0
  const syncFailures: string[] = []

  for (const game of games) {
    try {
      statCount += await syncGameBoxScore(game, isPast)
    } catch (e) {
      const { data: remaining, error } = await supabase
        .rpc('get_score_sync_games', { p_start_date: dateStr, p_end_date: dateStr })
        .select('id').eq('id', game.id)
      if (error) throw error
      if (!remaining?.length) {
        console.log(`[sync-stats] Game ${game.nba_game_id} left the available score inputs during recovery.`)
        continue
      }
      console.error(`[sync-stats] Error for ${game.nba_game_id}:`, errorMessage(e))
      syncFailures.push(`${game.nba_game_id}: ${errorMessage(e)}`)
    }
  }

  if (syncFailures.length > 0) {
    throw new Error(`[sync-stats] Failed to sync ${syncFailures.length} game(s) for ${dateStr}: ${syncFailures.join('; ')}`)
  }

  console.log(`[sync-stats] Upserted ${statCount} stat lines for ${dateStr}.`)
  return statCount
}

export async function syncStatsForDates(
  dateKeys: string[],
  onDateError?: (dateKey: string, error: unknown) => void,
): Promise<number> {
  if (dateKeys.length === 0) return 0

  let statCount = 0
  const failures: unknown[] = []
  for (const dateKey of dateKeys) {
    try {
      statCount += await syncStatsByDate(dateFromETDate(dateKey))
    } catch (error) {
      if (onDateError) onDateError(dateKey, error)
      else failures.push(error)
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Stats sync failed for some dates')
  return statCount
}

export async function findNextStatsGame(dateStr: string, afterGameId?: string): Promise<StatsSyncGame | null> {
  const games = await statsGamesForDate(dateStr, afterGameId, 1)
  return games[0] ?? null
}

export async function syncStatsGame(game: StatsSyncGame): Promise<number> {
  return syncGameBoxScore(game, true)
}

async function statsGamesForDate(dateStr: string, afterGameId?: string, limit?: number): Promise<StatsSyncGame[]> {
  const isPast = dateStr < toETDate(new Date())
  let query = supabase
    .rpc('get_score_sync_games', { p_start_date: dateStr, p_end_date: dateStr })
    .select('id, nba_game_id, week_number, season_year, status')
    .like('nba_game_id', '002%')
    .order('id', { ascending: true })
  if (!isPast) query = query.neq('status', 'Scheduled')

  const recheckCutoff = new Date(Date.now() - FINAL_STATS_RECHECK_MS).toISOString()
  query = query.or(`status.neq.Final,stats_synced_at.is.null,stats_synced_at.lt.${recheckCutoff}`)
  if (afterGameId) query = query.gt('id', afterGameId)
  if (limit !== undefined) query = query.limit(limit)
  const { data, error } = await query
  if (error) throw error
  return data ?? []
}

async function syncGameBoxScore(
  game: StatsSyncGame,
  skipScheduled: boolean,
  persist: (write: () => Promise<number>) => Promise<number> = write => write(),
  loadBoxScore: (game: StatsSyncGame) => Promise<NBABoxScore> = game => fetchBoxScore(game.nba_game_id!),
): Promise<number> {
  const providerGameId = game.nba_game_id
  if (!providerGameId) throw new Error(`NBA game ${game.id} is missing its provider id`)
  const boxScore = await loadBoxScore(game)
  if (game.status === 'Final' && boxScore.gameStatus !== 3) {
    throw new Error(`Final game box score is not final for ${providerGameId}`)
  }
  if (skipScheduled && boxScore.gameStatus === 1) return 0

  return await persist(() => retrySourceContention(async () => {
    await assertGameUnambiguous(game.id)
    validateBoxScorePlayers(boxScore, providerGameId)
    if (boxScore.gameStatus === 2 && (boxScore.liveSourceUpdatedAt ?? boxScore.sourceUpdatedAt)) {
      validateBoxScoreTotals(boxScore, providerGameId)
    }
    const playerIds = boxScore.liveSource === 'espn' ? boxScore.livePlayerIds : await recordBoxSides(boxScore, providerGameId)
    const resolved = await resolveBoxScorePlayers(boxScore, providerGameId, playerIds)
    const stats = resolved.map(({ player, playerId }) =>
      buildStatRow(player, playerId, game.id, game.season_year, game.week_number))
    let changed: number
    if (boxScore.gameStatus === 3) {
      changed = await saveFinalGameStats(game, providerGameId, stats, boxScore)
    } else if (boxScore.liveSourceUpdatedAt ?? boxScore.sourceUpdatedAt) {
      changed = await saveLiveFeedSnapshot(game.id, providerGameId, {
        source: boxScore.liveSource ?? 'nba', source_updated_at: (boxScore.liveSourceUpdatedAt ?? boxScore.sourceUpdatedAt)!,
        elapsed_seconds: gameElapsedSeconds(boxScore), stats, nba_witness_player_ids: boxScore.nbaWitnessPlayerIds ?? [],
        on_court_player_ids: isPausedLiveGame(boxScore) ? [] : resolved.filter(({ player }, i) => !stats[i].did_not_play && String(player.oncourt) === '1')
          .map(({ playerId }) => playerId),
        ...(isTeamScore(boxScore.homeTeam.score) && isTeamScore(boxScore.awayTeam.score) ? {
          status: 'InProgress', home_score: boxScore.homeTeam.score, away_score: boxScore.awayTeam.score, status_text: liveStatusText(boxScore),
        } : {}),
      })
    } else {
      changed = await saveGameStats(game.id, providerGameId, stats, false, gameElapsedSeconds(boxScore))
    }
    if (changed > 0) console.log(`[sync-stats] Game ${providerGameId}: ${changed}/${stats.length} stat line(s) changed.`)
    return stats.length
  }))
}

async function retrySourceContention<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      const failure = error as { code?: string; message?: string } | null
      if (attempt >= 4 || failure?.code !== 'PT409' || failure?.message !== 'Game inputs are being updated. Retry this operation.') throw error
      await new Promise(resolve => setTimeout(resolve, 100 * 2 ** attempt))
    }
  }
}

type BoxScoreTeam = {
  players?: NBABoxScorePlayer[]
  score?: unknown
  statistics?: { points?: number }
}

type BoxScorePlayers = {
  gameStatus?: number
  homeTeam?: BoxScoreTeam
  awayTeam?: BoxScoreTeam
}

export async function recordBoxSides(
  boxScore: { homeTeam?: { teamTricode?: unknown; players?: NBABoxScorePlayer[] }; awayTeam?: { teamTricode?: unknown; players?: NBABoxScorePlayer[] } },
  providerGameId: string,
): Promise<string[] | undefined> {
  const records = [boxScore.homeTeam, boxScore.awayTeam].flatMap((team) => {
    const side = team?.teamTricode
    return typeof side === 'string' && side.trim() ? (team?.players ?? []).map(player => ({
      provider_id: String(player.personId), display_name: player.name ?? '', nba_game_id: providerGameId, nba_team: side,
      identity_only: true,
      ...player.position && ['PG', 'SG', 'SF', 'PF', 'C', 'G', 'F'].includes(player.position) ? { metadata: { position: player.position } } : {},
    })) : []
  })
  if (records.length > 0) {
    const { results } = await resolvePlayerImports('nba_cdn', records)
    const count = (boxScore.homeTeam?.players?.length ?? 0) + (boxScore.awayTeam?.players?.length ?? 0)
    if (records.length === count && results.every(row => row.player_id !== null)) {
      return results.map(row => row.player_id!)
    }
  }
}

type FinalBoxScore = BoxScorePlayers & {
  sourceUpdatedAt?: string
  gameStatusText?: unknown
}

const isTeamScore = (score: unknown): score is number => Number.isSafeInteger(score) && (score as number) >= 0

function validateBoxScoreTotals(boxScore: BoxScorePlayers, providerGameId: string): void {
  const final = boxScore.gameStatus === 3
  for (const side of [boxScore.homeTeam, boxScore.awayTeam]) {
    const scores = final ? [side?.score, side?.statistics?.points] : [side?.score]
    const players = side?.players ?? []
    const sum = players.reduce((total, player) => total + (Number.isFinite(player.statistics?.points) ? player.statistics.points : 0), 0)
    for (const score of scores) {
      if (isTeamScore(score) && (!players.length || sum !== score)) {
        throw new Error(`${final ? 'Final' : 'Live'} box score player points (${sum}) disagree with team score (${score}) for ${providerGameId}`)
      }
    }
  }
}

export async function saveFinalScore(game: Pick<StatsSyncGame, 'id' | 'status' | 'home_score' | 'away_score' | 'game_status_text'>, providerGameId: string, boxScore: FinalBoxScore): Promise<void> {
  const home = boxScore.homeTeam?.score
  const away = boxScore.awayTeam?.score
  if (!isTeamScore(home) || !isTeamScore(away)) return
  if (game.status === 'Final' && game.home_score === home && game.away_score === away &&
      /^final/i.test(game.game_status_text ?? '')) return
  const text = typeof boxScore.gameStatusText === 'string' && boxScore.gameStatusText.trim() ? boxScore.gameStatusText : 'Final'
  const { error } = await supabase.rpc('save_live_scoreboard_atomic', {
    p_game_id: game.id, p_provider_game_id: providerGameId, p_status: 'Final',
    p_home_score: home, p_away_score: away, p_status_text: text, p_elapsed_seconds: 0,
  })
  if (error) throw error
}

export async function saveFinalGameStats(
  game: Pick<StatsSyncGame, 'id' | 'status' | 'home_score' | 'away_score' | 'game_status_text'>,
  providerGameId: string,
  stats: PlayerGameStatsInsert[],
  boxScore: FinalBoxScore,
): Promise<number> {
  const home = boxScore.homeTeam?.score
  const away = boxScore.awayTeam?.score
  if (boxScore.sourceUpdatedAt && isTeamScore(home) && isTeamScore(away)) {
    const { data, error } = await supabase.rpc('save_final_game_snapshot_atomic', {
      p_game_id: game.id, p_provider_game_id: providerGameId, p_stats: stats,
      p_source_updated_at: boxScore.sourceUpdatedAt, p_home_score: home, p_away_score: away,
      p_status_text: typeof boxScore.gameStatusText === 'string' && boxScore.gameStatusText.trim() ? boxScore.gameStatusText : 'Final',
    })
    if (error) throw error
    return data
  }
  await saveFinalScore(game, providerGameId, boxScore)
  return await saveGameStats(game.id, providerGameId, stats, true)
}

function statParticipation({ played, statistics }: NBABoxScorePlayer) {
  const parsed = typeof statistics.minutes === 'string' ? parseNBAMinutes(statistics.minutes) : null
  const minutesPlayed = parsed != null && Number.isFinite(parsed) ? parsed : null
  const didNotPlay = played === '0' || played === 0
    ? true
    : played === '1' || played === 1
      ? false
      : minutesPlayed == null
  return { minutesPlayed, didNotPlay }
}

export function validateBoxScorePlayers(boxScore: BoxScorePlayers, providerGameId: string): NBABoxScorePlayer[] {
  const allPlayers = [
    ...(boxScore.homeTeam?.players ?? []),
    ...(boxScore.awayTeam?.players ?? []),
  ]
  if (boxScore.gameStatus !== 3) return allPlayers
  if (!boxScore.homeTeam?.players?.length || !boxScore.awayTeam?.players?.length) {
    throw new Error(`Final box score has an empty team for ${providerGameId}`)
  }
  for (const player of allPlayers) {
    const stats = player.statistics
    if (!stats || typeof stats.minutes !== 'string' || FINAL_NUMERIC_STATS.some(key => !Number.isFinite(stats[key]))) {
      throw new Error(`Final box score has incomplete statistics for ${providerGameId}`)
    }
    const { minutesPlayed, didNotPlay } = statParticipation(player)
    if (!didNotPlay) continue
    // Scoring discards the entire DNP line. Even a short appearance can round to zero stored minutes.
    const hasTime = minutesPlayed !== null && /[1-9]/.test(stats.minutes)
    if (hasTime || FINAL_NUMERIC_STATS.some(key => stats[key] !== 0)) {
      throw new Error(`Final box score has a contradictory DNP for player ${player.personId} in ${providerGameId}`)
    }
  }
  validateBoxScoreTotals(boxScore, providerGameId)
  return allPlayers
}

export async function resolveBoxScorePlayers(
  boxScore: BoxScorePlayers,
  providerGameId: string,
  recordedPlayerIds?: string[],
): Promise<{ player: CdnGamePlayer; playerId: string }[]> {
  const allPlayers = validateBoxScorePlayers(boxScore, providerGameId)
  const resolved: { player: CdnGamePlayer; playerId: string }[] = []
  const playerIds = recordedPlayerIds ?? await resolveCdnPlayers(allPlayers.map(player => ({
    personId: String(player.personId), displayName: player.name ?? '',
  })), providerGameId)
  if (playerIds.length !== allPlayers.length) throw new Error(`Incomplete CDN identity receipt for ${providerGameId}`)
  for (const [index, player] of allPlayers.entries()) {
    if (boxScore.gameStatus !== 3 && 'status' in player && player.status === 'INACTIVE') continue
    const playerId = playerIds[index]
    if (playerId && player.statistics) {
      resolved.push({ player: { ...player, isHome: index < (boxScore.homeTeam?.players?.length ?? 0) }, playerId })
    }
  }
  if (boxScore.gameStatus === 3 && resolved.length !== allPlayers.length) {
    throw new Error(`Final box score has unresolved player stats for ${providerGameId}`)
  }
  return resolved
}

export async function saveGameStats(
  gameId: string,
  providerGameId: string,
  stats: PlayerGameStatsInsert[],
  isFinal: boolean,
  elapsedSeconds?: number,
): Promise<number> {
  const { data, error } = isFinal ? await supabase.rpc('save_game_stats_atomic', {
    p_game_id: gameId,
    p_provider_game_id: providerGameId,
    p_stats: stats,
    p_is_final: true,
  }) : await supabase.rpc('save_live_game_stats_atomic', {
    p_game_id: gameId, p_provider_game_id: providerGameId, p_stats: stats, p_elapsed_seconds: elapsedSeconds!,
  })
  if (error) throw error
  return data
}

export function buildStatRow(
  p: CdnGamePlayer,
  playerId: string,
  gameId: string,
  seasonYear: number,
  weekNumber: number,
): PlayerGameStatsInsert {
  const s = p.statistics
  const { minutesPlayed, didNotPlay } = statParticipation(p)

  const reb = s.reboundsTotal ?? 0
  const ast = s.assists ?? 0
  const pts = s.points ?? 0
  const stl = s.steals ?? 0
  const blk = s.blocks ?? 0

  const statCats = [pts >= 10, reb >= 10, ast >= 10, stl >= 10, blk >= 10].filter(Boolean).length

  return {
    player_id: playerId,
    game_id: gameId,
    is_home: p.isHome ?? null,
    season_year: seasonYear,
    week_number: weekNumber,
    minutes_played: minutesPlayed,
    points: pts,
    rebounds: reb,
    offensive_rebounds: s.reboundsOffensive ?? null,
    defensive_rebounds: s.reboundsDefensive ?? null,
    assists: ast,
    steals: stl,
    blocks: blk,
    turnovers: s.turnovers ?? null,
    personal_fouls: s.foulsPersonal ?? null,
    field_goals_made: s.fieldGoalsMade ?? null,
    field_goals_attempted: s.fieldGoalsAttempted ?? null,
    three_pointers_made: s.threePointersMade ?? null,
    three_pointers_attempted: s.threePointersAttempted ?? null,
    free_throws_made: s.freeThrowsMade ?? null,
    free_throws_attempted: s.freeThrowsAttempted ?? null,
    plus_minus: s.plusMinusPoints ?? null,
    double_double: statCats >= 2,
    triple_double: statCats >= 3,
    did_not_play: didNotPlay,
    updated_at: new Date().toISOString(),
  }
}

export async function syncLiveStatsGames(games: StatsSyncGame[], options: { loadBoxScore?: (game: StatsSyncGame) => Promise<NBABoxScore> } = {}): Promise<{ statLines: number; failures: unknown[]; importedGameIds: string[] }> {
  let statLines = 0
  const failures: unknown[] = []
  const importedGameIds: string[] = []
  let writes: Promise<number> = Promise.resolve(0)
  const persist = (write: () => Promise<number>) => {
    const pending = writes.then(write, write)
    writes = pending
    return pending
  }
  await runBounded(games.map(game => async () => {
    try {
      let available = false
      const lines = await syncGameBoxScore(game, true, persist, async item => {
        const box = await (options.loadBoxScore ? options.loadBoxScore(item) : fetchBoxScore(item.nba_game_id!))
        available = box.gameStatus !== 1
        return box
      })
      statLines += lines
      if (available) importedGameIds.push(game.id)
    } catch (error) {
      const failure = new Error(`NBA game ${game.nba_game_id}: ${errorMessage(error)}`, { cause: error })
      Object.assign(failure, { code: (error as { code?: string })?.code })
      failures.push(failure)
    }
  }), 4)
  return { statLines, failures, importedGameIds }
}
