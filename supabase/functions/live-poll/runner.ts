import { EspnBackoff, liveEspnSource, matchEspnGame, espnGame } from './espn.ts'
import type { EspnEvent } from './espn.ts'
import { prepareLiveSources, liveFailureText } from './fallback.ts'
import { shouldKeepPolling } from './policy.ts'
import { saveScoreboardGames } from './scoreboard.ts'
import { supabase } from '../_shared/supabase.ts'
import { fetchTodaysGames } from '../_shared/nba.ts'
import type { NBAGame } from '../_shared/nba.ts'
import { syncLiveStatsGames } from '../_shared/syncStats.ts'
import { syncScores } from '../_shared/syncScores.ts'
import { recordSyncRun } from '../_shared/syncRuns.ts'
import { errorMessage } from '../_shared/responses.ts'
import { startLeaseHeartbeat } from '../_shared/leaseHeartbeat.ts'
import { LIVE_POLL_LEASE_TTL_SECONDS, LIVE_POLL_LOCK_KEY } from '../_shared/livePoll.ts'
import { renewLivePollLease } from './lease.ts'
import { withWorkContext, withLiveScoreRetries, withPublicCheckpoint } from '../_shared/workContext.ts'
import { retryDatabaseContention } from '../_shared/databaseRetry.ts'
import type { Database } from '../_shared/database.ts'
import { createCheckpointPoller } from './checkpoint.ts'
import type { LiveTick } from './checkpoint.ts'
import { fetchLiveSnapshot } from '../_shared/liveSnapshot.ts'

const LIVE_TICK_MS = 30_000
const LIVE_TICK_BUDGET_MS = 18_000
const LIVE_RUN_MS = 110_000

type LiveGame = Database['public']['Functions']['get_live_poll_work']['Returns'][number]

async function loadWork(gameIds?: ReadonlySet<string>): Promise<LiveGame[]> {
  const request = gameIds
    ? supabase.rpc('get_live_checkpoint_inputs', { p_game_ids: [...gameIds] })
    : supabase.rpc('get_live_poll_work')
  const { data, error } = await request.abortSignal(AbortSignal.timeout(5000))
  if (error) throw error
  return data ?? []
}

async function stampAttempts(holder: string, checkedIds: string[], statIds: string[]): Promise<void> {
  if (!checkedIds.length && !statIds.length) return
  const { error } = await supabase.rpc('record_live_poll_attempts', {
    p_holder: holder, p_checked_ids: checkedIds, p_stats_ids: statIds,
  }).abortSignal(AbortSignal.timeout(5000))
  if (error) throw error
}

function hasEspnLiveGame(game: LiveGame, events: EspnEvent[]): boolean {
  if (game.status === 'Final') return false
  try {
    const event = matchEspnGame(game, events)
    return !!event && ['in', 'post'].includes(event.status.type.state)
  } catch (error) {
    console.error(`[live-poll] ESPN game identity failed for ${game.nba_game_id}:`, errorMessage(error))
    return false
  }
}

async function discoverEspnGames(work: LiveGame[], events: EspnEvent[]): Promise<LiveGame[]> {
  const unmatched = events.filter(event => ['in', 'post'].includes(event.status.type.state) &&
    !work.some(game => matchEspnGame(game, [event])))
  if (!unmatched.length) return work
  const dates = [...new Set(unmatched.map(event => new Date(event.date).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })))]
  const { data, error } = await supabase.from('nba_games')
    .select('id,nba_game_id,game_date,season_year,week_number,status,game_time,started_at,home_team,away_team,home_score,away_score,game_status_text,stats_synced_at')
    .eq('status', 'Scheduled').like('nba_game_id', '002%').in('game_date', dates)
    .abortSignal(AbortSignal.timeout(5000))
  if (error) throw error
  const existing = new Set(work.map(game => game.id))
  const extra = (data ?? []).filter(game => !existing.has(game.id) && matchEspnGame(game, unmatched))
    .map(game => ({ ...game, needs_scoreboard: true, needs_stats: true })) as LiveGame[]
  return [...work, ...extra]
}

type IngestTickCache = {
  espnByDates: Map<string, Promise<EspnEvent[] | null>>
  nbaScoreboard?: Promise<NBAGame[] | null>
  nbaStartsRecorded: boolean
  espnStartsRecordedDates: Set<string>
}

type IngestTickOptions = {
  skipScores?: boolean
  cache?: IngestTickCache
}

export async function ingestTick(holder: string, onRetry?: () => void, gameIds?: ReadonlySet<string>, receiptSignal?: AbortSignal, options?: IngestTickOptions): Promise<LiveTick> {
  let tickRetries = 0
  const retry = <T>(run: () => Promise<T>, failures?: (result: T) => unknown[]) => retryDatabaseContention(run, {
    failures, onRetry: () => { tickRetries++; onRetry?.() },
  })
  const select = (rows: LiveGame[]) => rows.filter((game): game is LiveGame & { nba_game_id: string } => !!game.nba_game_id && (!gameIds || gameIds.has(game.id)))
  let work = select(await retry(() => loadWork(gameIds)))
  if (!work.length) return { lines: 0, keepRunning: false, worked: false, failures: [], scoreRetries: 0, tickRetries }
  const boardGames = work.filter(game => game.needs_scoreboard)
  await retry(() => stampAttempts(holder, boardGames.filter(game => game.status === 'Scheduled').map(game => game.id), []))
  const dates = [...new Set(work.map(game => game.game_date).filter(Boolean))].sort()
  if (!dates.length) dates.push(new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }))
  const cache = options?.cache
  const datesKey = dates.join(',')
  const espn = work.some(game => game.status !== 'Final')
    ? (() => {
      const existing = cache?.espnByDates.get(datesKey)
      if (existing) return existing.then(rows => rows ?? [])
      const request = liveEspnSource.scoreboard(dates).catch(error => {
        if (!(error instanceof EspnBackoff)) console.warn('[live-poll] ESPN scoreboard unavailable; using NBA:', errorMessage(error))
        if (cache?.espnByDates.get(datesKey) === request) cache.espnByDates.delete(datesKey)
        return null
      })
      cache?.espnByDates.set(datesKey, request)
      return request.then(rows => rows ?? [])
    })() : Promise.resolve([])
  const nba = boardGames.length
    ? (() => {
      if (cache?.nbaScoreboard) return cache.nbaScoreboard.then(rows => rows ?? [])
      const request = fetchTodaysGames(2500).catch(error => {
        console.warn('[live-poll] NBA scoreboard unavailable:', errorMessage(error))
        if (cache?.nbaScoreboard === request) cache.nbaScoreboard = undefined
        return null
      })
      if (cache) cache.nbaScoreboard = request
      return request.then(rows => rows ?? [])
    })() : Promise.resolve([])
  const [events, nbaScoreboard] = await Promise.all([espn, nba])
  const failures: unknown[] = []
  let discovered = work
  try {
    const startSignal = receiptSignal ?? AbortSignal.timeout(5000)
    await withWorkContext({signal:startSignal},async () => {
      if (nbaScoreboard.length && !cache?.nbaStartsRecorded) {
        const nbaStarts = await saveScoreboardGames(nbaScoreboard,work,new Set(),startSignal)
        if (cache && !nbaStarts.length && !startSignal.aborted) cache.nbaStartsRecorded = true
        for (const failure of nbaStarts) console.error('[live-poll] start receipt failed:', failure.gameId, errorMessage(failure.error))
      }
      const pendingEspnDates = cache ? dates.filter(date => !cache.espnStartsRecordedDates.has(date)) : dates
      if (events.length && pendingEspnDates.length) {
        discovered = await withWorkContext({signal:AbortSignal.timeout(3000)}, () => retry(() => discoverEspnGames(work, events)))
        const starts = discovered.filter(game => game.status === 'Scheduled' && hasEspnLiveGame(game,events)
          && !nbaScoreboard.some(board => board.gameId === game.nba_game_id && board.gameStatus > 1)).map(game => {
            const event = matchEspnGame(game, events)!
            return espnGame(game.nba_game_id!, { ...event.competitions[0], status: event.status })
          })
        const espnStarts = await saveScoreboardGames(starts,discovered,new Set(),startSignal)
        if (cache && !espnStarts.length && !startSignal.aborted) {
          for (const date of pendingEspnDates) cache.espnStartsRecordedDates.add(date)
        }
        for (const failure of espnStarts) console.error('[live-poll] start receipt failed:', failure.gameId, errorMessage(failure.error))
      }
    })
  } catch(error) { console.error('[live-poll] start discovery failed:', errorMessage(error)) }
  const nbaFinalWork = work.filter(game => game.status !== 'Final' && nbaScoreboard.some(board => board.gameId === game.nba_game_id && board.gameStatus === 3))
  if (boardGames.length) {
    const fallbackBoards = nbaScoreboard.filter(game => (!gameIds || work.some(stored => stored.nba_game_id === game.gameId)) && (game.gameStatus !== 2 ||
      !work.some(stored => stored.nba_game_id === game.gameId && hasEspnLiveGame(stored, events))))
    if (fallbackBoards.length) {
      const boardFailures = await retry(() => saveScoreboardGames(fallbackBoards, work, gameIds), rows => rows.map(row=>row.error))
      for (const failure of boardFailures) {
        console.error('[live-poll] scoreboard game failed:', failure.gameId, errorMessage(failure.error))
        if (!gameIds || gameIds.has(failure.gameId)) failures.push(failure.error)
      }
    }
    if (fallbackBoards.length || !cache || work.some(game => !game.needs_stats && !hasEspnLiveGame(game, events))) {
      work = select(await retry(() => loadWork(gameIds)))
    }
  }
  for (const game of nbaFinalWork) if (!work.some(row => row.id === game.id)) work.push(game)
  if (!gameIds) for (const game of discovered) if (!work.some(row => row.id === game.id)) work.push(game)
  const statsGames = work.filter(game => game.needs_stats || hasEspnLiveGame(game, events) || nbaFinalWork.some(row => row.id === game.id))
  await retry(() => stampAttempts(holder, [], statsGames.filter(game => game.status === 'Final').map(game => game.id)))
  let lines = 0
  let scoreRetries = 0
  let importedGameIds: string[] = []
  if (statsGames.length) {
    try {
      const sources = await prepareLiveSources(statsGames, events, nbaScoreboard)
      failures.push(...sources.failures)
      const result = await retry(() => syncLiveStatsGames(statsGames, sources), result => result.failures)
      lines = result.statLines
      importedGameIds = result.importedGameIds
      // Only the saved box, not the scoreboard, can retire a game from this tick's work.
      work = work.filter(game => !sources.isFinalBox(game.id) || !importedGameIds.includes(game.id))
      failures.push(...result.failures)
    } catch (error) {
      failures.push(error)
    }
    if (!options?.skipScores) {
      try {
        await withLiveScoreRetries(() => syncScores(undefined, new Date(), {
          recoverStats: false, onPublicationRetry: () => { scoreRetries++ },
        }), () => { scoreRetries++ })
      } catch (error) {
        failures.push(error)
      }
    }
  }
  for (const error of failures) console.error('[live-poll] input failed:', error)
  const keepRunning = shouldKeepPolling(work)
  return { lines, keepRunning, worked: true, failures: failures.map(error => liveFailureText(error)), scoreRetries, tickRetries, importedGameIds }
}

export async function runLivePoll(request: Request): Promise<Response> {
  let leaseExpiresAt = Date.now() + LIVE_POLL_LEASE_TTL_SECONDS * 1000
  const { data: holder, error } = await supabase.rpc('try_live_poll_lease', {
    p_lock_key: LIVE_POLL_LOCK_KEY, p_ttl_seconds: LIVE_POLL_LEASE_TTL_SECONDS,
  }).abortSignal(AbortSignal.timeout(5000))
  if (error) throw error
  if (!holder) return Response.json({ ok: true, action: 'lease-skip', ticks: 0 })
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(new Error('Live ingestion reached its wall-clock limit')), 115_000)
  const heartbeat = startLeaseHeartbeat(() => renewLivePollLease(async timeoutMs => {
    const requestedAt = Date.now()
    const { data, error } = await supabase.rpc('renew_live_poll_lease', {
      p_lock_key: LIVE_POLL_LOCK_KEY, p_holder_id: holder, p_ttl_seconds: LIVE_POLL_LEASE_TTL_SECONDS,
    }).abortSignal(AbortSignal.timeout(timeoutMs))
    if (error) throw error
    if (data === true) leaseExpiresAt = requestedAt + LIVE_POLL_LEASE_TTL_SECONDS * 1000
    return data === true
  }, leaseExpiresAt - 1000), LIVE_POLL_LEASE_TTL_SECONDS * 1000 * 2 / 3, error => controller.abort(error ?? new Error('Live poll lease lost')))
  try {
    const result = await recordSyncRun('live-poll', async () => {
      const started = Date.now()
      let ticks = 0
      let statLines = 0
      let scoreRetries = 0
      let tickRetries = 0
      const failures: string[] = []
      const sourceModes = new Set<string>()
      const checkpointRetry = <T>(run: () => Promise<T>) => retryDatabaseContention(run,{ onRetry: () => { tickRetries++ } })
      const sharedUrl = Deno.env.get('LIVE_SNAPSHOT_BASE_URL')
      const checkpointTick = sharedUrl ? createCheckpointPoller({
        load: () => checkpointRetry(async () => {
          const { data, error } = await supabase.rpc('get_live_checkpoint_work',{p_include_scheduled:true}).abortSignal(AbortSignal.timeout(5000))
          if (error) throw error
          return data ?? []
        }),
        attempt: (holder,gameId) => checkpointRetry(() => stampAttempts(holder,[gameId],[])),
        start: (game,signal) => withPublicCheckpoint(false,async () => {
          const {error}=await supabase.rpc('save_live_scoreboard_atomic',{
            p_game_id:game.id,p_provider_game_id:game.nba_game_id!,p_status:'InProgress',
            p_home_score:game.home_score ?? 0,p_away_score:game.away_score ?? 0,
            p_status_text:'Live game discovered',p_elapsed_seconds:0,
          }).abortSignal(signal)
          if(error)throw error
        }),
        snapshot: async date => (await fetchLiveSnapshot(new URL(`/api/live/${date}`, sharedUrl).href, AbortSignal.timeout(5000))).body,
        beginTick: (): IngestTickCache => ({ espnByDates: new Map(), nbaStartsRecorded: false, espnStartsRecordedDates: new Set() }),
        ingest: (holder, gameIds, checkpointOnly, startSignal, tickState) => withPublicCheckpoint(Boolean(checkpointOnly), () =>
          ingestTick(holder, () => { tickRetries++ }, gameIds, startSignal, gameIds ? { skipScores: true, cache: tickState as IngestTickCache | undefined } : undefined)),
        syncScores: checkpointOnly => withPublicCheckpoint(checkpointOnly, async () => {
          let syncedRetries = 0
          const syncedFailures: string[] = []
          try {
            await withLiveScoreRetries(() => syncScores(undefined, new Date(), {
              recoverStats: false, onPublicationRetry: () => { syncedRetries++ },
            }), () => { syncedRetries++ })
          } catch (error) {
            console.error('[live-poll] input failed:', error)
            syncedFailures.push(liveFailureText(error))
          }
          return { scoreRetries: syncedRetries, failures: syncedFailures }
        }),
        record: (holder, gameIds) => checkpointRetry(async () => {
          const { error } = await supabase.rpc('record_live_checkpoint',{p_holder:holder,p_game_ids:gameIds}).abortSignal(AbortSignal.timeout(5000))
          if (error) throw error
        }),
      }) : null
      for (let next = started; next < started + LIVE_RUN_MS; next += LIVE_TICK_MS) {
        if (controller.signal.aborted || heartbeat.lost) break
        const wait = next - Date.now()
        if (wait > 0) {
          try {
            await new Promise<void>((resolve, reject) => {
              const onAbort = () => { clearTimeout(timer); reject(controller.signal.reason) }
              const timer = setTimeout(() => { controller.signal.removeEventListener('abort', onAbort); resolve() }, wait)
              controller.signal.addEventListener('abort', onAbort, { once: true })
            })
          } catch { break }
        }
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(LIVE_TICK_BUDGET_MS)])
          const tick = await withWorkContext({ signal, livePollHolder: holder }, () => checkpointTick ? checkpointTick(holder) : ingestTick(holder, () => { tickRetries++ }))
          sourceModes.add(tick.sourceMode ?? 'database')
          if (tick.worked) ticks++
          statLines += tick.lines
          scoreRetries += tick.scoreRetries
          failures.push(...tick.failures)
          if (!tick.keepRunning) break
        } catch (error) {
          ticks++
          failures.push(errorMessage(error))
          console.error('[live-poll] tick failed:', error)
        }
      }
      if (controller.signal.aborted || heartbeat.lost) failures.push(errorMessage(controller.signal.reason))
      return {
        result: { ok: failures.length === 0, action: 'loop', ticks, statLines, scoreRetries, tickRetries, sourceModes: [...sourceModes], elapsedMs: Date.now() - started, failures },
        rowsAffected: statLines, failure: failures.length ? failures.join('; ') : null,
      }
    }, request)
    return Response.json(result, { status: result.ok ? 200 : 500 })
  } finally {
    clearTimeout(deadline)
    heartbeat.stop()
    const { error } = await supabase.rpc('release_live_poll_lease', {
      p_lock_key: LIVE_POLL_LOCK_KEY, p_holder_id: holder,
    }).abortSignal(AbortSignal.timeout(5000))
    if (error) console.error('[live-poll] lease release failed:', error)
  }
}
