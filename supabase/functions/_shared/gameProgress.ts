import { gameAvailable, hasPeriodLabel, isPausedClockStatusText, isPeriodBreakStatus, periodBreakPeriod } from './gamePhase.ts'
import type { NBABoxScore, NBAGame } from './nba.ts'

export { isPeriodBreakStatus, periodBreakPeriod }

type Progress = { gameStatus: number; period?: number; gameClock?: string; gameStatusText?: string }

const isoClock = /^PT(?:(\d+)M)?(\d+(?:\.\d+)?)S$/
const nonClockSubMinute = /\b(?:delay(?:ed)?|min(?:ute)?s?)\b/i

export function isPausedLiveGame(game: Progress): boolean {
  if (game.gameStatus === 3) return true
  const text = game.gameStatusText?.trim() ?? ''
  if (!gameAvailable({ status: 'InProgress', game_status_text: text })) return true
  if (isPausedClockStatusText(text)) return true
  const clock = isoClock.exec(providerClock(game) ?? '')
  return Boolean(clock && Number(clock[1] ?? 0) === 0 && Number(clock[2]) === 0)
}

export function providerClock(game: Progress): string | undefined {
  const raw = game.gameClock?.trim()
  if (raw || game.gameStatus !== 2) return raw
  const text = game.gameStatusText?.trim() ?? ''
  if (/\b(?:am|pm)\b/i.test(text)) return undefined
  const match = /(?:^|\s)(\d{1,2}):(\d{2}(?:\.\d+)?)(?=\s|$)/.exec(text)
  if (match) return `PT${match[1]}M${match[2]}S`
  if (!hasPeriodLabel(text) || nonClockSubMinute.test(text) || !gameAvailable({ status: 'InProgress', game_status_text: text })) return undefined
  const subMinute = /(?:^|\s):(\d{1,2}(?:\.\d+)?)(?=\s|$)/.exec(text) ?? /(?:^|\s)(\d{1,2}\.\d+)(?=\s|$)/.exec(text)
  if (subMinute && Number(subMinute[1]) < 60) return `PT0M${subMinute[1]}S`
  return undefined
}

export function gameElapsedSeconds(game: Progress): number {
  if (game.gameStatus === 1) return 0
  const period = game.period ?? 0
  const raw = providerClock(game)
  const text = game.gameStatusText?.trim() ?? ''
  if (!raw && game.gameStatus === 2) {
    const breakPeriod = periodBreakPeriod(text)
    if (breakPeriod !== null && period === breakPeriod) {
      return Math.min(period, 4) * 720 + Math.max(period - 4, 0) * 300
    }
  }
  const clock = isoClock.exec(raw ?? '')
  if (!Number.isInteger(period) || period < 1 || !clock) throw new Error('Live game progress is missing or invalid')
  const remaining = Number(clock[1] ?? 0) * 60 + Number(clock[2])
  const length = period <= 4 ? 720 : 300
  if (!Number.isFinite(remaining) || Number(clock[2]) >= 60 || remaining > length) throw new Error('Live game clock is outside its period')
  return Math.min(period - 1, 4) * 720 + Math.max(period - 5, 0) * 300 + length - remaining
}

// Saved games carry a text label, not the provider's separate period and clock fields.
export function liveStatusText(game: Progress): string {
  const text = game.gameStatusText?.trim() ?? ''
  if (game.gameStatus !== 2 || !game.period || /half|end|delay|awaiting/i.test(text)
    || !gameAvailable({ status: 'InProgress', game_status_text: text })) return text
  const clock = isoClock.exec(providerClock(game) ?? '')
  if (!clock) return text
  const period = game.period <= 4 ? `Q${game.period}` : game.period === 5 ? 'OT' : `${game.period - 4}OT`
  const mins = Number(clock[1] ?? 0)
  const secs = Number(clock[2])
  if (mins === 0 && secs > 0 && secs < 1) {
    return `${period} 0:00.${Math.max(1, Math.min(9, Math.floor(secs * 10 + 1e-9)))}`
  }
  return `${period} ${mins}:${String(Math.floor(secs)).padStart(2, '0')}`
}

// Prefer an explicit ESPN prior-period break when NBA preloads the next period at its full clock with the same score.
export function preRestartBreakOverride(
  nba: Progress & { homeTeam: { score?: number }; awayTeam: { score?: number } },
  espn: (Progress & { homeTeam: { score?: number }; awayTeam: { score?: number } }) | undefined,
): { period: number; gameClock: string; gameStatusText: string } | null {
  if (!espn || nba.gameStatus !== 2 || espn.gameStatus !== 2) return null
  const nbaPeriod = nba.period ?? 0
  if (!Number.isInteger(nbaPeriod) || nbaPeriod < 2) return null
  const breakPeriod = periodBreakPeriod(espn.gameStatusText)
  if (breakPeriod !== nbaPeriod - 1 || espn.period !== breakPeriod) return null
  if (nba.homeTeam.score !== espn.homeTeam.score || nba.awayTeam.score !== espn.awayTeam.score) return null
  const clock = isoClock.exec(providerClock(nba) ?? '')
  if (!clock) return null
  const remaining = Number(clock[1] ?? 0) * 60 + Number(clock[2])
  const length = nbaPeriod <= 4 ? 720 : 300
  if (remaining !== length) return null
  const text = espn.gameStatusText?.trim()
  if (!text) return null
  return { period: breakPeriod, gameClock: 'PT0M00S', gameStatusText: text }
}

// A board cannot replace box timing across a score change or period boundary.
export function withBoardClock(box: NBABoxScore, board: NBAGame | undefined): NBABoxScore {
  if (!board || providerClock(box) || box.gameStatus !== 2 || board.gameStatus !== 2
    || box.gameId !== board.gameId || box.period !== board.period || box.homeTeam.teamTricode !== board.homeTeam.teamTricode
    || box.awayTeam.teamTricode !== board.awayTeam.teamTricode || box.homeTeam.score !== board.homeTeam.score
    || box.awayTeam.score !== board.awayTeam.score || /half|end|delay/i.test(box.gameStatusText ?? '')
    || !gameAvailable({ status: 'InProgress', game_status_text: box.gameStatusText })) return box
  const clock = providerClock(board)
  return clock ? { ...box, gameClock: clock, gameStatusText: board.gameStatusText || box.gameStatusText } : box
}
