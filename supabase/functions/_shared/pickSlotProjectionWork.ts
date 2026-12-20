import { lastTaxiYear, projectPickSlots, type SlotPlayerInjury, type SlotProjectionSnapshot, type SlotSnapshotPlayer, type SlotSnapshotWeek } from './projectedSlots.ts'
import type { PickPredictionInput } from './pickPredictionWork.ts'

type TeamRecord = { id: string; wins: number; losses: number; ties: number; pointsFor: number }
type MatchupInput = {
  week: number
  weekStart: string
  weekEnd: string
  home: string
  away: string
  homePoints: number
  awayPoints: number
  homeFinal: number | null
  awayFinal: number | null
}
type PlayerInput = {
  memberId: string
  location: SlotSnapshotPlayer['location']
  projection: number | null
  perGame: number | null
  games: number
  birthdate: string | null
  nbaTeam: string | null
  injuryStatus: string | null
  returnDate: string | null
  nbaDraftNumber: number | null
  careerGames: number | null
  taxiStart: number | null
}
type FreeAgentInput = { projection: number | null; perGame: number | null; games: number }
type PickInput = { id: string; year: number; round: number; originalOwnerId: string; currentOwnerId: string; slot?: number | null }
type SwapInput = { year: number; round: number; holderId: string; counterpartyId: string }

export type PickSlotInput = {
  leagueId: string
  pricing: PickPredictionInput
  historyCurrent?: boolean
  seasonYear: number
  today: string
  readAt: string
  futurePickYears: number
  snake: boolean
  starters: number
  rosterSize: number
  taxiSlots: number
  taxiMaxSeasons: number | null
  teams: TeamRecord[]
  previousTeams: TeamRecord[] | null
  matchups: MatchupInput[]
  games: [string, string, string][]
  players: PlayerInput[]
  freeAgents: FreeAgentInput[]
  nbaTeamGames: Record<string, { played: number; left: number }>
  picks: PickInput[]
  swaps: SwapInput[]
}

export type PickSlotRow = { id: string; slot: number; odds: number[] }

const DAY_MS = 86_400_000
const OUT_STATUSES = new Set(['out', 'o', 'ir', 'ir-lti', 'suspended', 'suspension'])
const DAY_TO_DAY_STATUSES = new Set(['gtd', 'dtd', 'questionable', 'doubtful', 'game time decision', 'day-to-day'])

function injury(status: string | null): SlotPlayerInjury {
  const key = status?.trim().toLowerCase() ?? ''
  if (OUT_STATUSES.has(key)) return 'out'
  return DAY_TO_DAY_STATUSES.has(key) ? 'day-to-day' : null
}

function record(team: TeamRecord) {
  return { wins: Number(team.wins), losses: Number(team.losses), ties: Number(team.ties), pointsFor: Number(team.pointsFor) }
}

// Turns get_pick_slot_inputs into the engine's index-based snapshot. Day 0 is the league's Eastern date the
// reader ran on, and every date is a plain calendar date, so whole-day differences in UTC are exact.
export function buildSlotSnapshot(input: PickSlotInput): SlotProjectionSnapshot {
  const today = Date.parse(input.today)
  const dayOf = (date: string) => Math.round((Date.parse(date) - today) / DAY_MS)
  const teamIndex = new Map(input.teams.map((team, index) => [team.id, index]))
  const n = input.teams.length

  const weeks = new Map<number, SlotSnapshotWeek>()
  for (const matchup of input.matchups) {
    const a = teamIndex.get(matchup.home), b = teamIndex.get(matchup.away)
    if (a == null || b == null) continue
    let week = weeks.get(matchup.week)
    if (!week) {
      week = { firstDay: dayOf(matchup.weekStart), lastDay: dayOf(matchup.weekEnd), pairs: [], scored: new Array(n).fill(0), expected: new Array(n).fill(null) }
      weeks.set(matchup.week, week)
    }
    week.pairs.push(a, b)
    if (week.firstDay < 0) {
      week.scored![a] = Number(matchup.homePoints)
      week.scored![b] = Number(matchup.awayPoints)
    }
    week.expected![a] = matchup.homeFinal == null ? null : Number(matchup.homeFinal)
    week.expected![b] = matchup.awayFinal == null ? null : Number(matchup.awayFinal)
  }
  const orderedWeeks = [...weeks.entries()].sort(([a], [b]) => a - b).map(([, week]) => week)

  // NBA teams become bit positions so a day's schedule is one 32-bit mask.
  const nbaTeams = [...new Set(input.games.flatMap(([, home, away]) => [home, away]))].sort()
  const bit = new Map(nbaTeams.slice(0, 32).map((team, index) => [team, index]))
  const days = Math.max(0, ...orderedWeeks.map(week => week.lastDay + 1))
  const nbaTeamsByDay = new Array<number>(days).fill(0)
  for (const [date, home, away] of input.games) {
    const day = dayOf(date)
    if (day < 0 || day >= days) continue
    if (bit.has(home)) nbaTeamsByDay[day] |= 1 << bit.get(home)!
    if (bit.has(away)) nbaTeamsByDay[day] |= 1 << bit.get(away)!
  }

  const players: SlotSnapshotPlayer[] = input.players.map(player => {
    const games = Math.max(0, Number(player.games) || 0)
    const teamGames = player.nbaTeam == null ? null : input.nbaTeamGames[player.nbaTeam]
    return {
      team: teamIndex.get(player.memberId) ?? -1,
      location: player.location,
      projection: player.projection == null ? null : Number(player.projection),
      seasonPoints: games > 0 ? (Number(player.perGame) || 0) * games : 0,
      seasonGames: games,
      age: player.birthdate ? (today - Date.parse(player.birthdate)) / (365.25 * DAY_MS) : null,
      nbaTeam: player.nbaTeam == null ? null : bit.get(player.nbaTeam) ?? null,
      injury: injury(player.injuryStatus),
      returnDay: player.returnDate ? dayOf(player.returnDate) : null,
      nbaDraftNumber: player.nbaDraftNumber,
      taxiLastYear: player.location === 'taxi' ? lastTaxiYear({
        seasonYear: input.seasonYear, taxiStart: player.taxiStart, taxiMaxSeasons: input.taxiMaxSeasons,
        careerGames: player.careerGames, seasonGames: games,
        teamGamesPlayed: Number(teamGames?.played) || 0, teamGamesLeft: Number(teamGames?.left) || 0,
      }) : null,
    }
  })

  const previousById = new Map((input.previousTeams ?? []).map(team => [team.id, team]))
  const previous = input.teams.map(team => previousById.get(team.id))

  return {
    seasonYear: input.seasonYear,
    lastYear: input.seasonYear + Math.max(1, input.futurePickYears) - 1,
    rounds: Math.max(1, ...input.picks.map(pick => pick.round)),
    snake: input.snake,
    starters: input.starters,
    rosterSize: input.rosterSize,
    taxiSlots: input.taxiSlots,
    taxiSeasons: input.taxiMaxSeasons,
    teams: input.teams.map(record),
    previousTeams: previous.every(team => team != null) ? previous.map(team => record(team!)) : null,
    nbaTeamsByDay,
    weeks: orderedWeeks,
    players,
    freeAgents: input.freeAgents.map(agent => {
      const games = Math.max(0, Number(agent.games) || 0)
      return {
        projection: agent.projection == null ? null : Number(agent.projection),
        seasonPoints: games > 0 ? (Number(agent.perGame) || 0) * games : 0,
        seasonGames: games,
      }
    }),
    picks: input.picks.map(pick => ({
      year: pick.year, round: pick.round,
      original: teamIndex.get(pick.originalOwnerId) ?? -1, owner: teamIndex.get(pick.currentOwnerId) ?? -1,
      ...(pick.slot == null ? {} : { slot: Number(pick.slot) }),
    })),
    swaps: input.swaps.map(swap => ({
      year: swap.year, round: swap.round,
      holder: teamIndex.get(swap.holderId) ?? -1, counterparty: teamIndex.get(swap.counterpartyId) ?? -1,
    })),
  }
}

export function buildPickSlotRows(input: PickSlotInput): PickSlotRow[] {
  const result = projectPickSlots(buildSlotSnapshot(input))
  const n = result.teams
  return input.picks.flatMap((pick, index) => {
    const slot = result.projectedSlot[index]
    if (!slot) return []
    return [{ id: pick.id, slot, odds: Array.from(result.odds.subarray(index * n, index * n + n)) }]
  })
}
