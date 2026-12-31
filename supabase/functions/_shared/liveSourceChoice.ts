import { gameElapsedSeconds, isPeriodBreakStatus } from './gameProgress.ts'
import { parseNBAMinutes } from './nba.ts'
import type { NBABoxScore, NBAGame } from './nba.ts'

export function newerNbaSource(nba: NBABoxScore | undefined, espn: NBAGame): boolean {
  if (!nba) return false
  if (nba.gameStatus === 3) return true
  if (nba.gameStatus !== 2) return false
  const timestamp = nba.liveSourceUpdatedAt ?? nba.sourceUpdatedAt
  return (timestamp ? Date.parse(timestamp) : NaN) >= Date.parse(espn.sourceUpdatedAt ?? '')
    || gameElapsedSeconds(nba) > gameElapsedSeconds(espn)
}

// Requires the same per-player stat completeness and shooting/point invariants as compactBox/compactPlayer.
export function nbaBoxIsComplete(box: NBABoxScore): boolean {
  const seen = new Set<number>()
  for (const side of [box.homeTeam, box.awayTeam]) {
    if (!side?.players?.length || typeof side.score !== 'number' || !Number.isFinite(side.score) || side.score < 0) return false
    let pointsSum = 0
    for (const player of side.players) {
      const id = player.personId === 196295686 ? 1641794 : player.personId
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) return false
      seen.add(id)
      const s = player.statistics
      if (!s) return false
      const didNotPlay = player.played === '0' || player.played === 0
      if (!didNotPlay) {
        const minutes = parseNBAMinutes(s.minutes)
        if (minutes == null || !Number.isFinite(minutes) || minutes < 0) return false
        const required = [
          s.points, s.reboundsTotal, s.assists, s.steals, s.blocks, s.turnovers, s.threePointersMade,
          s.fieldGoalsMade, s.fieldGoalsAttempted, s.freeThrowsMade, s.freeThrowsAttempted, s.foulsPersonal,
        ]
        if (required.some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0)) return false
        if (s.fieldGoalsMade > s.fieldGoalsAttempted || s.threePointersMade > s.fieldGoalsMade || s.freeThrowsMade > s.freeThrowsAttempted) return false
      }
      pointsSum += typeof s.points === 'number' && Number.isFinite(s.points) ? s.points : 0
    }
    if (pointsSum !== side.score) return false
  }
  return true
}

export function nbaBoxIsCurrent(box: NBABoxScore, reference: NBAGame | undefined, observedAt: number, breakStatusText?: string | null): boolean {
  const timestamp = Date.parse(box.liveSourceUpdatedAt ?? box.sourceUpdatedAt ?? '')
  if (!Number.isFinite(timestamp) || observedAt - timestamp > 10_000) return false
  if (!reference) return true
  const input = !box.gameStatusText?.trim() && isPeriodBreakStatus(breakStatusText)
    ? { ...box, gameStatusText: breakStatusText! } : box
  try {
    return gameElapsedSeconds(input) >= gameElapsedSeconds(reference)
      && box.homeTeam.score === reference.homeTeam.score
      && box.awayTeam.score === reference.awayTeam.score
  } catch {
    return false
  }
}

// True when an inconsistent NBA box has player points exceeding the team score (score reversal mid-propagation)
// and a non-ahead ESPN candidate still carries the higher pre-reversal score on that team.
export function espnWouldUndoNbaReversal(nba: NBABoxScore | undefined, espn: NBAGame | undefined): boolean {
  if (!nba || !espn || nba.gameStatus !== 2) return false
  const homeScore = nba.homeTeam?.score
  const awayScore = nba.awayTeam?.score
  if (typeof homeScore !== 'number' || typeof awayScore !== 'number') return false
  const sumPoints = (players: NBABoxScore['homeTeam']['players'] | undefined) =>
    (players ?? []).reduce((sum, player) => sum + (typeof player.statistics?.points === 'number' && Number.isFinite(player.statistics.points) ? player.statistics.points : 0), 0)
  const homeReversal = sumPoints(nba.homeTeam?.players) > homeScore && espn.homeTeam.score > homeScore
  const awayReversal = sumPoints(nba.awayTeam?.players) > awayScore && espn.awayTeam.score > awayScore
  if (!homeReversal && !awayReversal) return false
  try {
    return gameElapsedSeconds(espn) <= gameElapsedSeconds(nba)
  } catch {
    return false
  }
}
