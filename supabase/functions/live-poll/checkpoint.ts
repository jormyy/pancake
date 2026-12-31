import { runBounded } from '../_shared/runBounded.ts'
import { readLiveSnapshot } from '../_shared/liveSnapshot.ts'
import type { Database } from '../_shared/database.ts'
import type { LiveSnapshot } from '../_shared/liveSnapshot.ts'

export type CheckpointGame = Database['public']['Functions']['get_live_checkpoint_work']['Returns'][number]
export type LiveTick = { lines: number; keepRunning: boolean; worked: boolean; failures: string[]; scoreRetries: number; tickRetries: number; sourceMode?: 'public' | 'database'; importedGameIds?: string[] }
export const CHECKPOINT_INTERVAL_MS = 30 * 60 * 1000
// Reserve time before the 18s tick abort so slow imports stop early enough to flush shared syncScores and checkpoint records.
const SHARED_SYNC_RESERVE_MS = 5000

export function createCheckpointPoller(dependencies: {
  load: () => Promise<CheckpointGame[]>
  snapshot: (date: string) => Promise<unknown>
  ingest: (holder: string, gameIds?: ReadonlySet<string>, checkpointOnly?: boolean, startSignal?: AbortSignal, tickState?: unknown) => Promise<LiveTick>
  record: (holder: string, gameIds: string[]) => Promise<void>
  beginTick?: () => unknown
  syncScores?: (checkpointOnly: boolean) => Promise<{ scoreRetries: number; failures: string[] }>
  attempt?: (holder: string, gameId: string) => Promise<void>
  start?: (game: CheckpointGame, signal: AbortSignal) => Promise<void>
  now?: () => number
}) {
  const now = dependencies.now ?? Date.now
  let startOffset = 0
  let pendingScoreSync = false
  let pendingNonCheckpointSync = false
  return async (holder: string): Promise<LiveTick> => {
    const deadline = now() + 16000
    const importDeadline = dependencies.syncScores ? deadline - SHARED_SYNC_RESERVE_MS : deadline
    const work = await dependencies.load()
    const snapshots = new Map<string,LiveSnapshot>()
    await Promise.all([...new Set(work.map(game => game.game_date))].map(async date => {
      try {
        const snapshot = readLiveSnapshot(await dependencies.snapshot(date),date,now())
        if (snapshot) snapshots.set(date,snapshot)
      } catch { snapshots.delete(date) }
    }))
    if ([...snapshots.values()].some(snapshot => snapshot.mode === 'database')) {
      return {...await dependencies.ingest(holder),sourceMode:'database'}
    }
    const result: LiveTick = {lines:0,keepRunning:false,worked:true,failures:[],scoreRetries:0,tickRetries:0,sourceMode:'public'}
    const offset = work.length ? startOffset % work.length : 0
    let nextOffset = offset
    const startDeadline = Math.min(now()+5000,deadline-5000)
    const startSignal = AbortSignal.timeout(Math.max(0,startDeadline-now()))
    const startWork = [...work.slice(offset), ...work.slice(0, offset)]
    await runBounded(startWork.map((game,index) => async () => {
      if (now() >= startDeadline || startSignal.aborted) return
      const matches = (snapshots.get(game.game_date)?.games ?? []).filter(row => row.nbaId === game.nba_game_id
        || row.nbaId == null && row.home.team === game.home_team && row.away.team === game.away_team)
      const source = matches.length === 1 ? matches[0] : undefined
      if (game.status !== 'Scheduled' || !source || source.status === 'Scheduled'
        || source.updatedAt < now()-120000 || source.updatedAt > now()+5000) return
      nextOffset = (offset+index+1) % work.length
      try { await dependencies.start?.(game,AbortSignal.any([startSignal,AbortSignal.timeout(3000)])) }
      catch(error) { result.failures.push(String(error)) }
    }),2)
    startOffset = startSignal.aborted || now() >= startDeadline ? nextOffset : offset+1
    const tickState = dependencies.beginTick?.()
    const pendingRecord: string[] = []
    const activeGames = new Set<string>()
    for (const game of work) {
      const matches = (snapshots.get(game.game_date)?.games ?? []).filter(row => row.nbaId === game.nba_game_id
        || row.nbaId == null && row.home.team === game.home_team && row.away.team === game.away_team)
      const source = matches.length === 1 ? matches[0] : undefined
      const fresh = source && source.updatedAt >= now()-120000 && source.updatedAt <= now()+5000
      const starting = game.status === 'Scheduled' && fresh && source.status !== 'Scheduled'
      const eastern = new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'}).format(new Date(now()))
      const retryDue = !game.checked_at || now()-Date.parse(game.checked_at) >= CHECKPOINT_INTERVAL_MS
      const scheduled = game.status === 'Scheduled' && (game.game_time ? Date.parse(game.game_time) <= now()
        && (Date.parse(game.game_time) >= now()-45*60*1000 || retryDue)
        : retryDue && (game.game_date < new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'}).format(new Date(now())) || Number(eastern) >= 11))
      const overdue = !game.checkpoint_at || now()-Date.parse(game.checkpoint_at) >= CHECKPOINT_INTERVAL_MS
      const active = game.status === 'InProgress' || game.needs_final_check || starting || scheduled
      if (active) activeGames.add(game.id)
      const due = game.needs_final_check || starting || scheduled && overdue
        || game.status === 'InProgress' && (overdue || source?.status === 'Final' || source?.completionPending || source?.status === 'Scheduled')
      if (!due || now() >= importDeadline) continue
      try {
        await dependencies.attempt?.(holder,game.id)
        const checkpointOnly = game.status === 'InProgress' && source?.status === 'InProgress' && !source.completionPending
        const imported = await dependencies.ingest(holder,new Set([game.id]),checkpointOnly,startSignal,tickState)
        result.lines += imported.lines
        result.scoreRetries += imported.scoreRetries
        result.tickRetries += imported.tickRetries
        result.failures.push(...imported.failures)
        if (imported.importedGameIds?.length) {
          pendingScoreSync = true
          if (!checkpointOnly) pendingNonCheckpointSync = true
        }
        if (imported.worked && !imported.failures.length && imported.importedGameIds?.includes(game.id)) {
          if (dependencies.syncScores) pendingRecord.push(game.id)
          else await dependencies.record(holder,[game.id])
          if (!imported.keepRunning) activeGames.delete(game.id)
        }
      } catch (error) { result.failures.push(String(error)) }
    }
    if (dependencies.syncScores && pendingScoreSync) {
      try {
        const synced = await dependencies.syncScores(!pendingNonCheckpointSync)
        result.scoreRetries += synced.scoreRetries
        result.failures.push(...synced.failures)
        if (!synced.failures.length) {
          pendingScoreSync = false
          pendingNonCheckpointSync = false
          if (pendingRecord.length) await dependencies.record(holder,pendingRecord)
        }
      } catch (error) { result.failures.push(String(error)) }
    }
    result.keepRunning = activeGames.size > 0 || pendingScoreSync
    return result
  }
}
