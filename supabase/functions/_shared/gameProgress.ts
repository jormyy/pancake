import { gameAvailable } from './gamePhase.ts'
import type { NBABoxScore, NBAGame } from './nba.ts'

type Progress = { gameStatus: number; period?: number; gameClock?: string; gameStatusText?: string }

const isoClock = /^PT(?:(\d+)M)?(\d+(?:\.\d+)?)S$/

export function isPeriodBreakStatus(text: string | null | undefined): boolean {
  const trimmed = text?.trim() ?? ''
  return /^half(?:time)?$/i.test(trimmed) || /^end(?:\s+of)?\b/i.test(trimmed)
}

export function isPausedLiveGame(game: Progress): boolean {
  if (game.gameStatus === 3) return true
  const text = game.gameStatusText?.trim() ?? ''
  if (!gameAvailable({ status: 'InProgress', game_status_text: text })) return true
  if (/\b(?:half|end(?:\s+of)?\b|delay|awaiting|pending)/i.test(text)) return true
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
    if (/^half(?:time)?$/i.test(text)) return 1440
    if (/^end(?:\s+of)?\b/i.test(text) && Number.isInteger(period) && period >= 1) {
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
