import { gameAvailable } from './gamePhase.ts'
import type { NBABoxScore, NBAGame } from './nba.ts'

type Progress = { gameStatus: number; period?: number; gameClock?: string; gameStatusText?: string }

const isoClock = /^PT(?:(\d+)M)?(\d+(?:\.\d+)?)S$/
const periodLabel = /\b(?:Q[1-4]|[1-4](?:st|nd|rd|th)(?:\s+(?:qtr|quarter|period))?|(?:\d+)?OT(?:\d+)?|\d+(?:st|nd|rd|th)\s+overtime|overtime)\b/i
const nonClockSubMinute = /\b(?:delay(?:ed)?|min(?:ute)?s?)\b/i

export function periodBreakPeriod(text: string | null | undefined): number | null {
  const trimmed = text?.trim() ?? ''
  if (!trimmed) return null
  if (/^half(?:time)?$/i.test(trimmed)) return 2
  const qCode = /^end(?:\s+of)?\s+q([1-4])$/i.exec(trimmed)
  if (qCode) return Number(qCode[1])
  const qWord = /^end(?:\s+of)?\s+([1-4])(?:st|nd|rd|th)(?:\s+(?:qtr|quarter|period))?$/i.exec(trimmed)
  if (qWord) return Number(qWord[1])
  const ot = /^end(?:\s+of)?\s+(?:(\d+)?ot(\d+)?|(\d+)(?:st|nd|rd|th)\s+(?:ot|overtime)|overtime)$/i.exec(trimmed)
  if (ot) {
    if (ot[1] && ot[2]) return null
    const count = Number(ot[1] ?? ot[2] ?? ot[3] ?? 1)
    if (!Number.isInteger(count) || count < 1) return null
    return 4 + count
  }
  return null
}

export function isPeriodBreakStatus(text: string | null | undefined): boolean {
  return periodBreakPeriod(text) !== null
}

export function isPausedLiveGame(game: Progress): boolean {
  if (game.gameStatus === 3) return true
  const text = game.gameStatusText?.trim() ?? ''
  if (!gameAvailable({ status: 'InProgress', game_status_text: text })) return true
  if (isPeriodBreakStatus(text) || /\b(?:delay(?:ed)?|awaiting|pending)\b/i.test(text)) return true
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
  if (!periodLabel.test(text) || nonClockSubMinute.test(text) || !gameAvailable({ status: 'InProgress', game_status_text: text })) return undefined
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
  return `${period} ${Number(clock[1] ?? 0)}:${String(Math.floor(Number(clock[2]))).padStart(2, '0')}`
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
