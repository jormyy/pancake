import { fetchBoxScore, fetchTodaysGames, parseNBAMinutes } from '../../supabase/functions/_shared/nba.ts'
import type { NBABoxScore, NBABoxScorePlayer, NBAGame } from '../../supabase/functions/_shared/nba.ts'
import { gameElapsedSeconds, providerClock, withBoardClock } from '../../supabase/functions/_shared/gameProgress.ts'
import { nbaBoxIsCurrent } from '../../supabase/functions/_shared/liveSourceChoice.ts'
import { runBounded } from '../../supabase/functions/_shared/runBounded.ts'
import { EspnLiveSource, espnGame, matchEspnGame } from '../../supabase/functions/live-poll/espn.ts'
import type { EspnEvent } from '../../supabase/functions/live-poll/espn.ts'
import type { LiveLine, LiveSnapshot, PublicLiveGame } from '../../core/src/live/overlay.ts'
import { liveLineStats } from '../../core/src/live/codec.ts'
import { isPeriodBreakStatus } from '../../core/src/live/phase.ts'

const etDate = (value: number | string) => new Date(value).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })

function firstText(...values: unknown[]): string | null {
  for (const value of values) {
    const text = typeof value === 'string' ? value.trim() : ''
    if (text) return text
  }
  return null
}

function clockSeconds(clock: string | null | undefined): number | null {
  const match = /^PT(?:(\d+)M)?([\d.]+)S$/.exec(clock ?? '')
  if (!match) return null
  const seconds = Number(match[1] ?? 0) * 60 + Number(match[2])
  return Number.isFinite(seconds) ? seconds : null
}

function statusTextFor(box: NBABoxScore, board?: NBAGame, event?: EspnEvent): string | null {
  return firstText(box.gameStatusText, board?.gameStatusText, event?.status.type.detail)
}

function elapsedSeconds(game: { gameStatus: number; period?: number; gameClock?: string; gameStatusText?: string }, statusText?: string | null): number {
  const input = !game.gameStatusText?.trim() && isPeriodBreakStatus(statusText) ? { ...game, gameStatusText: statusText! } : game
  try { return gameElapsedSeconds(input) } catch {}
  return -1
}

function newerNba(nba: NBABoxScore, espn: NBAGame, board: NBAGame | undefined, event: EspnEvent | undefined): boolean {
  if (nba.gameStatus === 3) return true
  if (nba.gameStatus !== 2) return false
  const timestamp = nba.liveSourceUpdatedAt ?? nba.sourceUpdatedAt
  return (timestamp ? Date.parse(timestamp) : NaN) >= Date.parse(espn.sourceUpdatedAt ?? '')
    || elapsedSeconds(nba, statusTextFor(nba, board, event)) > elapsedSeconds(espn, espn.gameStatusText)
}

function reuseWindow(game: PublicLiveGame): number {
  if (game.status === 'Final') return Infinity
  if (game.completionPending) return 300000
  if (isPeriodBreakStatus(game.statusText)) return 0
  const remaining = clockSeconds(game.clock)
  return remaining !== null && remaining <= 10 ? 0 : 60000
}

function boardDate(game: NBAGame, now: number) {
  const extra = game as NBAGame & { gameEt?: string; gameCode?: string }
  if (extra.gameEt && Number.isFinite(Date.parse(extra.gameEt))) return etDate(extra.gameEt)
  const date = /^(\d{4})(\d{2})(\d{2})\//.exec(extra.gameCode ?? '')
  return date ? `${date[1]}-${date[2]}-${date[3]}` : etDate(now)
}

function compactPlayer(player: NBABoxScorePlayer, id = String(player.personId === 196295686 ? 1641794 : player.personId)): LiveLine {
  if (!/^\d+$/.test(id)) throw new Error('Invalid provider player identity')
  const s = player.statistics
  const minutes = parseNBAMinutes(s.minutes)
  const didNotPlay = player.played === '0' || player.played === 0
  const required = [s.points,s.reboundsTotal,s.assists,s.steals,s.blocks,s.turnovers,s.threePointersMade,
    s.fieldGoalsMade,s.fieldGoalsAttempted,s.freeThrowsMade,s.freeThrowsAttempted,s.foulsPersonal]
  if (!didNotPlay && (minutes == null || required.some(value=>typeof value!=='number' || !Number.isFinite(value) || value<0))) throw new Error('Provider player line is incomplete')
  const row: LiveLine = [id,s.points ?? 0,s.reboundsTotal ?? 0,s.assists ?? 0,s.steals ?? 0,s.blocks ?? 0,
    s.turnovers ?? 0,s.threePointersMade ?? 0,s.fieldGoalsMade ?? 0,s.fieldGoalsAttempted ?? 0,
    s.freeThrowsMade ?? 0,s.freeThrowsAttempted ?? 0,s.foulsPersonal ?? 0,minutes ?? 0,didNotPlay ? 1 : 0]
  if (!liveLineStats(row)) throw new Error('Invalid provider stat line')
  return row
}

function compactBox(box: NBABoxScore, board: NBAGame | undefined, event: EspnEvent | undefined, observedAt: number, ids?: Map<NBABoxScorePlayer, string>): PublicLiveGame {
  if (![2,3].includes(box.gameStatus)) throw new Error('Provider box has not started')
  // Only borrow a period-break label when box text is empty; never borrow another source's running clock.
  const resolvedText = statusTextFor(box, board, event)
  const breakFallback = !box.gameStatusText?.trim() && isPeriodBreakStatus(resolvedText) ? resolvedText! : undefined
  if (box.gameStatus !== 3) gameElapsedSeconds(breakFallback ? { ...box, gameStatusText: breakFallback } : box)
  const updatedAt = Date.parse(box.liveSourceUpdatedAt ?? box.sourceUpdatedAt ?? board?.sourceUpdatedAt ?? '')
  if (!Number.isFinite(updatedAt) || updatedAt > observedAt+5000) throw new Error('Provider snapshot has an invalid source timestamp')
  const sides = [box.homeTeam,box.awayTeam].map(side => {
    const players = side.players.map(player => compactPlayer(player, ids?.get(player)))
    if (!players.length || new Set(players.map(row => row[0])).size !== players.length || !Number.isFinite(side.score)
      || players.reduce((sum, row) => sum+row[1],0) !== side.score) throw new Error('Provider box is incomplete')
    return { team: side.teamTricode, score: side.score!, players }
  })
  const identities = sides.flatMap(side => side.players.map(player => player[0]))
  const completionPending = box.gameStatus !== 3 && (event?.status.type.state === 'post' || box.gameStatusText === 'Awaiting final stats')
  // A scoreboard can advance during a scoreless possession before the player box is republished.
  // Use only the same provider's matching board, keeping the stat revision on the box.
  const boardGame = ids && event?.status.type.state === 'in'
    ? espnGame(event.id, { ...event.competitions[0], status: event.status }) : board
  const ahead = box.gameStatus === 2 && !completionPending && boardGame?.gameStatus === 2 && boardGame.period === box.period
    && boardGame.homeTeam.score === box.homeTeam.score && boardGame.awayTeam.score === box.awayTeam.score
    && elapsedSeconds(boardGame, boardGame.gameStatusText) > elapsedSeconds(box, box.gameStatusText)
  const timing = ahead ? boardGame : box
  const statusText = ahead ? firstText(boardGame.gameStatusText) : statusTextFor(box, board, event)
  const clock = providerClock(timing)
  const paused = box.gameStatus === 3 || completionPending || clockSeconds(clock) === 0
    || isPeriodBreakStatus(statusText) || /\b(?:delay|suspend|postpon|cancel)/i.test(statusText ?? '')
  const onCourt = paused ? [] : [box.homeTeam,box.awayTeam].flatMap(side => side.players
    .filter(player => String(player.oncourt) === '1' && String(player.played) !== '0')
    .map(player => ids?.get(player) ?? String(player.personId === 196295686 ? 1641794 : player.personId)))
  if (new Set(identities).size !== identities.length) throw new Error('Provider player appears on both sides')
  return { id: board?.gameId ?? `espn:${event!.id}`, nbaId: board?.gameId ?? null, espnId: event?.id ?? null,
    source: ids ? 'espn' : 'nba', status: box.gameStatus === 3 ? 'Final' : 'InProgress', updatedAt,
    ...(completionPending ? {completionPending:true} : {}),
    period: timing.period, clock, statusText: statusText ?? undefined,
    home: sides[0], away: sides[1], ...(onCourt.length ? { onCourt } : {}) }
}

function nbaIsCurrent(box: NBABoxScore, board: NBAGame | undefined, event: EspnEvent | undefined, observedAt: number): boolean {
  if (box.gameStatus === 3 || !event) return true
  if (event.status.type.state === 'pre') return nbaBoxIsCurrent(box, undefined, observedAt)
  const reference = espnGame(event.id,{...event.competitions[0],status:event.status})
  return nbaBoxIsCurrent(box, reference, observedAt, statusTextFor(box, board, event))
}

function scoreboardState(board: NBAGame | undefined, event: EspnEvent | undefined) {
  const espn = event && ['in','post'].includes(event.status.type.state) ? espnGame(event.id,{...event.competitions[0],status:event.status}) : undefined
  const reference = board ?? espn
  return { key: JSON.stringify([board && [board.gameStatus,board.period,board.gameClock,board.homeTeam.score,board.awayTeam.score,firstText(board.gameStatusText)],
    event && [event.status.type.state,event.status.period,event.status.displayClock,event.competitions[0].competitors.map(side => side.score),firstText(event.status.type.shortDetail,event.status.type.description),firstText(event.status.type.detail)]]),
    home: reference?.homeTeam.score, away: reference?.awayTeam.score }
}

export function createSnapshotSource(now: () => number = Date.now) {
  const espn = new EspnLiveSource(now,1500)
  const unchanged = new Map<string,{ key: string; game: PublicLiveGame; at: number }>()
  return async (date: string): Promise<LiveSnapshot> => {
    for (const [id,entry] of unchanged) if (now()-entry.at > 43200000) unchanged.delete(id)
    const results = await Promise.allSettled([fetchTodaysGames(1500),espn.scoreboard([date])])
    if (results.every(result => result.status === 'rejected')) throw new Error('Both public score providers are unavailable')
    const boards = results[0].status === 'fulfilled' ? results[0].value : []
    const events = results[1].status === 'fulfilled' ? results[1].value.filter(event => etDate(event.date) === date && event.season?.type === 2) : []
    const year = Number(date.slice(0,4)) + (Number(date.slice(5,7)) >= 10 ? 1 : 0)
    const catalog: { board?: NBAGame; event?: EspnEvent }[] = []
    const failures: string[] = []
    for (const board of boards) {
      try {
        if (boardDate(board,now()) !== date) continue
        if (![1,2,3].includes(board.gameStatus) || ![board.homeTeam,board.awayTeam].every(team =>
          team && /^[A-Z]{2,4}$/.test(team.teamTricode) && Number.isFinite(team.score) && team.score! >= 0)
          || board.homeTeam.teamTricode === board.awayTeam.teamTricode) throw new Error('Invalid scoreboard row')
        const event = matchEspnGame({game_date:date,season_year:year,
          home_team:board.homeTeam.teamTricode,away_team:board.awayTeam.teamTricode},events)
        if (board.gameStatus !== 1 || event && ['in','post'].includes(event.status.type.state)) catalog.push({board,event})
      } catch { failures.push(board.gameId) }
    }
    for (const event of events) if (['in','post'].includes(event.status.type.state) && !catalog.some(item => item.event?.id === event.id)) catalog.push({event})
    if (catalog.length > 15) throw new Error('Public slate is larger than the supported limit')
    const games: PublicLiveGame[] = []
    await runBounded(catalog.map(({board,event}) => async () => {
      const id = `${date}:${board?.gameId ?? `espn:${event!.id}`}`
      let state: ReturnType<typeof scoreboardState> | undefined
      try { state = scoreboardState(board,event) } catch { state = undefined }
      const kept = unchanged.get(id)
      if (state && kept?.key === state.key && now()-kept.at < reuseWindow(kept.game)) { games.push(kept.game); return }
      const remember = (game: PublicLiveGame) => {
        if (state && game.home.score === state.home && game.away.score === state.away) unchanged.set(id,{ key: state.key, game, at: now() })
        else unchanged.delete(id)
        games.push(game)
      }
      try {
        const nbaResult = await (board ? fetchBoxScore(board.gameId,1500) : Promise.resolve(undefined))
          .then(value => ({status:'fulfilled' as const,value}),reason => ({status:'rejected' as const,reason}))
        let nba = nbaResult.status === 'fulfilled' ? nbaResult.value : undefined
        if (nba && (nba.gameId !== board?.gameId || nba.gameEt && etDate(nba.gameEt) !== date
          || nba.homeTeam.teamTricode !== board?.homeTeam.teamTricode || nba.awayTeam.teamTricode !== board?.awayTeam.teamTricode)) nba = undefined
        let nbaCompact: PublicLiveGame | undefined
        if (nba) {
          try {
            nba = withBoardClock(nba, board)
            nbaCompact = compactBox(nba,board,event,now())
          } catch { nba = undefined }
        }
        if (nba && nbaCompact && nbaIsCurrent(nba,board,event,now())) { remember(nbaCompact); return }
        const other = event && ['in','post'].includes(event.status.type.state) ? await espn.summary(event).catch(() => undefined) : undefined
        if (nba && nbaCompact && (!other || newerNba(nba,other.game,board,event))) remember(nbaCompact)
        else if (other) {
          const identities = new Map(other.players.map(row => [row.player,row.espnId]))
          const box = { ...other.game, gameEt: null,
            homeTeam: { ...other.game.homeTeam, players: other.players.filter(row => row.team === other.game.homeTeam.teamTricode).map(row => row.player) },
            awayTeam: { ...other.game.awayTeam, players: other.players.filter(row => row.team === other.game.awayTeam.teamTricode).map(row => row.player) } }
          remember(compactBox(box,board,event,now(),identities))
        } else if (nbaCompact) remember(nbaCompact)
        else throw new Error('No valid live box')
      } catch {
        failures.push(board?.gameId ?? `espn:${event!.id}`)
      }
    }),8)
    if ((catalog.length || failures.length) && !games.length) throw new Error('No public game snapshot is usable')
    return { version: 1, mode: 'public', date, capturedAt: now(), games: games.sort((a,b) => a.id.localeCompare(b.id)),
      ...(failures.length ? { unavailable: failures.sort() } : {}) }
  }
}
