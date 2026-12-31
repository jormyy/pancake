import { workFetch } from '../_shared/workContext.ts'
import { sourceTimestamp } from '../_shared/sourceTimestamp.ts'
import { gameElapsedSeconds, periodBreakPeriod } from '../_shared/gameProgress.ts'
import type { NBAGame, NBABoxScorePlayer } from '../_shared/nba.ts'
import { sourceEnvironment } from '../_shared/sourceEnvironment.ts'

const ESPN = sourceEnvironment('ESPN_LIVE_BASE_URL') ?? 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba'
const teamCode = (code: string) => ({ GS: 'GSW', NY: 'NYK', NO: 'NOP', SA: 'SAS', UTAH: 'UTA', WSH: 'WAS' })[code] ?? code

function firstText(...values: unknown[]): string | null {
  for (const value of values) {
    const text = typeof value === 'string' ? value.trim() : ''
    if (text) return text
  }
  return null
}

type Status = { period: number; displayClock: string; type: { state: string; completed?: boolean; detail?: string; shortDetail?: string; description?: string } }
type Competition = { date: string; status: Status; competitors: { homeAway: string; score: string; team: { abbreviation: string } }[] }
export type EspnEvent = { id: string; date: string; season?: { type: number; year: number }; status: Status; competitions: Competition[] }
export type EspnSummary = {
  header: { id: string; season: { type: number; year: number }; competitions: Competition[] }
  meta?: { lastUpdatedAt?: string }
  boxscore?: { players: { team: { abbreviation: string }; statistics: { names: string[]; athletes: { athlete: { id: string; displayName: string }; active?: boolean; didNotPlay: boolean; stats: string[] }[] }[] }[] }
}
export type EspnPlayer = { espnId: string; player: NBABoxScorePlayer; team: string }

async function get<T>(path: string, timeoutMs = 2500): Promise<T> {
  const response = await workFetch(`${ESPN}${path}`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
  if (!response.ok) throw new EspnHttpError(response.status, path)
  return await response.json() as T
}

class EspnHttpError extends Error {
  readonly status: number
  constructor(status: number, path: string) {
    super(`ESPN ${status} for ${path}`)
    this.status = status
  }
}
class EspnSnapshotError extends Error {}
export class EspnBackoff extends Error {}

type Backoff = { failures: number; retryAt: number }

export class EspnLiveSource {
  private backoffs = new Map<string, Backoff>()

  private readonly now: () => number
  private readonly timeoutMs: number

  constructor(now: () => number = () => Date.now(), timeoutMs = 2500) {
    this.now = now
    this.timeoutMs = timeoutMs
  }

  private async request<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.backoffs.get(key)
    if (previous && this.now() < previous.retryAt) throw new EspnBackoff(`ESPN ${key}: backoff until ${new Date(previous.retryAt).toISOString()}`)
    try {
      const value = await run()
      this.backoffs.delete(key)
      return value
    } catch (error) {
      const failures = error instanceof EspnSnapshotError ? 1 : Math.min((previous?.failures ?? 0) + 1, 4)
      // Retrying an explicit denial every tick wastes the time available for the NBA fallback.
      const delay = error instanceof EspnSnapshotError ? 10_000
        : error instanceof EspnHttpError && error.status === 403 ? 120_000
        : Math.min(120_000, 20_000 * 2 ** (failures - 1))
      this.backoffs.set(key, { failures, retryAt: this.now() + delay })
      throw error
    }
  }

  scoreboard(dates: string[]): Promise<EspnEvent[]> {
    return this.request('scoreboard', async () => {
      const days = [...new Set(dates)].sort().map(date => date.replaceAll('-', ''))
      const pages = await Promise.all(days.map(day => get<{ events: EspnEvent[] }>(`/scoreboard?dates=${day}&limit=100`, this.timeoutMs)))
      if (pages.some(page => !Array.isArray(page.events))) throw new Error('ESPN scoreboard has invalid events')
      const payload = { events: pages.flatMap(page => page.events) }
      const counts=new Map<string,number>()
      for(const event of payload.events)if(event && typeof event.id==='string')counts.set(event.id,(counts.get(event.id)??0)+1)
      const events=payload.events.filter(event=>{
        if(!event || typeof event.id!=='string' || !Number.isFinite(Date.parse(event.date))
          || !['pre','in','post'].includes(event.status?.type?.state) || !Array.isArray(event.competitions)
          || event.competitions.length!==1 || !Array.isArray(event.competitions[0]?.competitors) || counts.get(event.id)!==1)return false
        const sides=event.competitions[0].competitors
        if(sides.length!==2 || sides.some(side=>!side || !['home','away'].includes(side.homeAway) || !/^[A-Z]{2,4}$/.test(side.team?.abbreviation)))return false
        if(new Set(sides.map(side=>side.homeAway)).size!==2)return false
        try {if(event.status.type.state!=='pre')espnGame(event.id,{...event.competitions[0],status:event.status});return true}catch{return false}
      })
      if(!events.length && payload.events.length)throw new Error([...counts.values()].some(count=>count>1)
        ?'ESPN scoreboard has duplicate games':'ESPN scoreboard has invalid events')
      return events
    })
  }

  summary(event: EspnEvent): Promise<ReturnType<typeof parseEspnSummary>> {
    return this.request(event.id, async () => {
      const payload = await get<EspnSummary>(`/summary?event=${encodeURIComponent(event.id)}`, this.timeoutMs)
      try {
        const parsed = parseEspnSummary(payload, event)
        if (Date.parse(parsed.sourceUpdatedAt) > this.now() + 5000) throw new Error(`ESPN ${event.id}: future source timestamp`)
        return parsed
      } catch (error) {
        throw new EspnSnapshotError(error instanceof Error ? error.message : String(error), { cause: error })
      }
    })
  }
}

export const liveEspnSource = new EspnLiveSource()

export function espnGame(id: string, competition: Competition): NBAGame {
  const home = competition.competitors.find(team => team.homeAway === 'home')
  const away = competition.competitors.find(team => team.homeAway === 'away')
  const status = competition.status
  if (!home || !away || !['in', 'post'].includes(status.type.state)) throw new Error(`ESPN ${id}: live sides/status missing`)
  const detail = firstText(status.type.detail, status.type.shortDetail, status.type.description)
  const rawClock = typeof status.displayClock === 'string' ? status.displayClock.trim() : ''
  const clock = rawClock ? /^(?:(\d+):)?(\d{1,2})(?:\.(\d+))?$/.exec(rawClock) : null
  const breakPeriod = periodBreakPeriod(detail)
  const blankBreak = !rawClock && (status.type.state === 'post' || (breakPeriod !== null && status.period === breakPeriod))
  if (!clock && !blankBreak) throw new Error(`ESPN ${id}: invalid clock`)
  const period = status.period
  const game = {
    gameId: id, gameStatus: 2, period,
    gameClock: clock ? `PT${clock[1] ?? '0'}M${clock[2].padStart(2, '0')}${clock[3] ? '.' + clock[3] : ''}S` : 'PT0M00S',
    gameStatusText: status.type.state === 'post' ? 'Awaiting final stats' : firstText(status.type.detail) ?? (rawClock ? `${rawClock} Q${period}` : detail ?? `Q${period}`),
    homeTeam: { teamTricode: teamCode(home.team.abbreviation), score: Number(home.score) },
    awayTeam: { teamTricode: teamCode(away.team.abbreviation), score: Number(away.score) },
  }
  if ([home.score, away.score].some(score => !/^\d+$/.test(score) || !Number.isSafeInteger(Number(score)) || Number(score) > 2_147_483_647)) throw new Error(`ESPN ${id}: invalid score`)
  gameElapsedSeconds(game)
  return game
}

export function matchEspnGame(game: { game_date: string; home_team: string; away_team: string; season_year: number }, events: EspnEvent[]): EspnEvent | undefined {
  const matches = events.filter(event => {
    if (event.season?.type !== 2 || event.season.year !== game.season_year) return false
    const date = new Date(event.date).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
    const competitors = event.competitions[0]?.competitors ?? []
    return date === game.game_date && competitors.some(team => team.homeAway === 'home' && teamCode(team.team.abbreviation) === game.home_team)
      && competitors.some(team => team.homeAway === 'away' && teamCode(team.team.abbreviation) === game.away_team)
  })
  if (matches.length > 1) throw new Error(`Ambiguous ESPN game for ${game.away_team}@${game.home_team}/${game.game_date}`)
  return matches[0]
}

export function fallbackReason(nba: NBAGame | undefined, espn: NBAGame, now = Date.now()): string | null {
  if (!nba) return 'nba-unavailable'
  if (nba.gameStatus === 3) return null
  const elapsed = gameElapsedSeconds(nba)
  const ahead = gameElapsedSeconds(espn) > elapsed
  const scoreDiffers = nba.homeTeam.score !== espn.homeTeam.score || nba.awayTeam.score !== espn.awayTeam.score
  const age = nba.sourceUpdatedAt ? now - Date.parse(nba.sourceUpdatedAt) : 0
  if ((ahead || scoreDiffers) && age > 90_000 && gameElapsedSeconds(espn) >= elapsed) return 'nba-source-age'
  if (gameElapsedSeconds(espn) - elapsed > 90) return 'nba-clock-lag'
  return null
}

export function parseEspnSummary(summary: EspnSummary, event: EspnEvent): { game: NBAGame; players: EspnPlayer[]; sourceUpdatedAt: string } {
  if (summary.header.id !== event.id || summary.header.season.type !== 2 || summary.header.season.year !== event.season?.year) throw new Error(`ESPN ${event.id}: summary identity changed`)
  const header = summary.header.competitions[0]
  const final = header.status.type.state === 'post' && !firstText(header.status.displayClock)
  const game = espnGame(event.id, final ? { ...header, status: { ...event.status, type: header.status.type } } : header)
  const reference = espnGame(event.id, { ...event.competitions[0], status: event.status })
  if (game.homeTeam.teamTricode !== reference.homeTeam.teamTricode || game.awayTeam.teamTricode !== reference.awayTeam.teamTricode) throw new Error(`ESPN ${event.id}: summary sides changed`)
  const sourceUpdatedAt = sourceTimestamp(summary.meta?.lastUpdatedAt)
  if (!sourceUpdatedAt) throw new Error(`ESPN ${event.id}: summary source timestamp missing`)
  const sides = summary.boxscore?.players ?? []
  if (sides.length !== 2 || new Set(sides.map(side => teamCode(side.team.abbreviation))).size !== 2) throw new Error(`ESPN ${event.id}: incomplete box sides`)
  const seen = new Set<string>()
  const players = sides.flatMap(side => {
    const team = teamCode(side.team.abbreviation)
    if (![game.homeTeam.teamTricode, game.awayTeam.teamTricode].includes(team)) throw new Error(`ESPN ${event.id}: unexpected box side`)
    const groups = side.statistics.filter(group => group.names.includes('PTS'))
    if (groups.length !== 1) throw new Error(`ESPN ${event.id}: ambiguous statistics`)
    const group = groups[0]
    const result = group.athletes.map(row => {
      const id = row.athlete.id
      if (!/^\d+$/.test(id) || seen.has(id)) throw new Error(`ESPN ${event.id}: duplicate/invalid athlete ${id}`)
      seen.add(id)
      if (row.didNotPlay === true) return { espnId:id,team,player:{ personId:0,name:row.athlete.displayName,played:0,
        statistics:{minutes:'PT0M00S',points:0,reboundsTotal:0,reboundsOffensive:0,reboundsDefensive:0,assists:0,
          steals:0,blocks:0,turnovers:0,foulsPersonal:0,plusMinusPoints:0,fieldGoalsMade:0,fieldGoalsAttempted:0,
          threePointersMade:0,threePointersAttempted:0,freeThrowsMade:0,freeThrowsAttempted:0} } }
      const values = Object.fromEntries(group.names.map((name, index) => [name, row.stats[index]]))
      const count = (name: string, signed = false) => {
        if (!(signed ? /^[+-]?\d+$/ : /^\d+$/).test(values[name] ?? '')) throw new Error(`ESPN ${event.id}/${id}: invalid ${name}`)
        const value = Number(values[name])
        if (!Number.isSafeInteger(value) || value > 2_147_483_647 || value < (signed ? -2_147_483_648 : 0)) throw new Error(`ESPN ${event.id}/${id}: out-of-range ${name}`)
        return value
      }
      const pair = (name: string) => {
        const match = /^(\d+)-(\d+)$/.exec(values[name] ?? '')
        if (!match || Number(match[1]) > Number(match[2]) || !Number.isSafeInteger(Number(match[2])) || Number(match[2]) > 2_147_483_647) throw new Error(`ESPN ${event.id}/${id}: invalid ${name}`)
        return [Number(match[1]), Number(match[2])]
      }
      const rawMin = (values.MIN ?? '').trim()
      const unknownMin = rawMin === '-' || rawMin === '--'
      const minutes = unknownMin ? null : /^(\d+)(?::(\d{2}))?$/.exec(rawMin)
      if (!unknownMin && (!minutes || Number(minutes[2] ?? 0) > 59)) throw new Error(`ESPN ${event.id}/${id}: invalid MIN`)
      const [fgm, fga] = pair('FG'), [tpm, tpa] = pair('3PT'), [ftm, fta] = pair('FT')
      const statistics = {
        minutes: minutes ? `PT${minutes[1]}M${minutes[2] ?? '00'}S` : '', points: count('PTS'), reboundsTotal: count('REB'), assists: count('AST'),
        reboundsOffensive: count('OREB'), reboundsDefensive: count('DREB'), steals: count('STL'), blocks: count('BLK'),
        turnovers: count('TO'), foulsPersonal: count('PF'), plusMinusPoints: count('+/-', true),
        fieldGoalsMade: fgm, fieldGoalsAttempted: fga, threePointersMade: tpm, threePointersAttempted: tpa, freeThrowsMade: ftm, freeThrowsAttempted: fta,
      }
      return { espnId: id, team, player: { personId: 0, name: row.athlete.displayName, played: 1, oncourt: row.active === true ? '1' : '0', statistics } }
    })
    if (!result.length || result.reduce((sum, row) => sum + row.player.statistics.points, 0) !== (team === game.homeTeam.teamTricode ? game.homeTeam.score : game.awayTeam.score)) throw new Error(`ESPN ${event.id}: incomplete team points`)
    return result
  })
  return { game: { ...game, sourceUpdatedAt }, players, sourceUpdatedAt }
}
