import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadClaimWeek } from '@/lib/claim-week/load'
import { readScreenView } from '@/lib/cache/screen-cache'
import { apiReadPost } from '@/lib/shared/api'
import { setSessionOwner } from '@/lib/session-cache-registry'
import type { LineupPlayer, LineupSlot } from '@/lib/lineup'
import type { LeagueScheduleView } from '@/lib/cache/view-types'
import { compareClaimWeek, type Day } from '@/lib/claim-week/lineup'
import { checkClaim, type ClaimScope, type WeekEditor } from '@/lib/claim-week/preview'
import { rosterPlayer } from './helpers/fixtures'

vi.mock('@/lib/shared/api', () => ({ apiReadPost: vi.fn(), apiPost: vi.fn() }))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: vi.fn() }))
vi.mock('@/lib/server-clock', () => ({ serverClockKnown: () => true, serverClockOffset: () => 0 }))
vi.mock('@/lib/alert', () => ({ confirmAction: vi.fn(), showAlert: vi.fn() }))

const now = Date.parse('2026-12-28T18:00:00Z')
const run = Date.parse('2026-12-29T08:00:00Z')
function player(displayName: string, nbaTeam: string, position: string, lineupPin: LineupPlayer['lineupPin'] = null): LineupPlayer {
    return { playerId: displayName, rosterPlayerId: `${nbaTeam}-${displayName}`, displayName, nbaTeam,
        position, eligiblePositions: [position], injuryStatus: null, nbaId: null, lineupPin }
}
const pickup = player('Alex Vega', 'POR', 'PG')
const reed = player('Eli Reed', 'CHI', 'C', 'start')
const king = player('Jules King', 'ATL', 'PG')
const stone = player('Max Stone', 'UTA', 'F')
const center = player('Nikola Jokić', 'DEN', 'C')
const slot = (slotType: string, player: LineupPlayer | null = null): LineupSlot => ({ slotType, player })
function day(date: string, teams: string[], starters: LineupSlot[], bench: LineupPlayer[] = []): Day {
    const games = teams.map((team, i) => ({ id: `${date}-${team}`, nba_game_id: `00226${date.slice(5).replace('-', '')}${i}`,
        home_team: team, away_team: ['BOS', 'LAL', 'MIA', 'OKC'][i], game_date: date, game_time: `${date}T23:30:00Z`,
        home_score: 0, away_score: 0, status: 'Scheduled', game_status_text: null }))
    return { date, games, starters, bench, startedTeams: [] }
}
const tuesday = () => day('2026-12-29', ['POR', 'ATL', 'DEN', 'CLE'], [slot('G', king), slot('UTIL', center), slot('C', player('Jarrett Allen', 'CLE', 'C'))])
const week = () => [day('2026-12-28', ['POR'], [slot('G')]), tuesday(),
    day('2026-12-31', ['POR'], [slot('G'), slot('UTIL')]),
    day('2027-01-01', ['CHI'], [slot('C', reed)]),
    day('2027-01-02', ['POR', 'ATL'], [slot('G', player('Trae Young', 'ATL', 'PG')), slot('UTIL')])]

// The approved Waiver Claim example compares one pickup against three different drops.
describe('This week: saved starts, not forecasts', () => {
    it('keeps Monday visible and Friday’s pinned center at risk outside the pickup schedule', () => {
        const result = compareClaimWeek(week(), pickup, reed, run, now)
        expect(result.fits).toBe(2)
        expect(result.games.map(g => g.result)).toEqual(['Before claim', 'Eligible slots full', { slot: 'G', moves: [] }, { slot: 'UTIL', moves: [] }])
        expect(result.losses).toEqual([{ date: '2027-01-01', slot: 'C', pin: 'start' }])
    })
    it('counts a replacement but not an extra start, and distinguishes a drop without starts', () => {
        const result = compareClaimWeek(week(), pickup, king, run, now)
        expect(result.fits).toBe(3)
        expect(result.games[1].result).toEqual({ slot: 'G', moves: [], replaces: 'Jules King' })
        expect(result.losses).toEqual([{ date: '2026-12-29', slot: 'G', pin: null }])
        expect(compareClaimWeek(week(), pickup, stone, run, now)).toMatchObject({ fits: 2, losses: [] })
    })
    it('moves a point guard out of G for a guard-only pickup, not the reverse', () => {
        const date = day('2026-12-29', ['POR', 'ATL'], [slot('G', king), slot('PG')])
        const guard = { ...pickup, eligiblePositions: ['G'] }
        expect(compareClaimWeek([date], guard, null, run, now).games[0].result).toEqual({ slot: 'G', moves: [{ name: 'Jules King', from: 'G', to: 'PG' }] })
        date.starters[0].player = { ...king, eligiblePositions: ['G'] }
        expect(compareClaimWeek([date], guard, null, run, now).fits).toBe(0)
    })
    it('keeps a suspended departed starter and a locked bench pin in their saved places', () => {
        const date = day('2026-12-29', ['POR', 'ATL'], [slot('G', { ...king, rosterPlayerId: '' })], [{ ...king, playerId: 'Bench guard', lineupPin: 'start' }])
        date.games[1].game_status_text = 'Suspended'
        expect(compareClaimWeek([date], pickup, null, run, now)).toMatchObject({ fits: 0, losses: [] })
        date.startedTeams = ['ATL', 'LAL']
        expect(compareClaimWeek([date], pickup, king, run, now)).toMatchObject({ fits: null, losses: [], games: [{ result: 'Unconfirmed' }] })
        date.starters[0].player = null
        date.startedTeams.push('POR')
        expect(compareClaimWeek([date], pickup, null, run, now).games).toEqual([])
    })
    it('respects unsaved Start preferences, injury fallback and conflicting pins without inventing losses', () => {
        const pin = { ...king, lineupPin: 'start' as const }
        const date = day('2026-12-29', ['POR', 'ATL'], [slot('G')], [pin])
        expect(compareClaimWeek([date], pickup, null, run, now).fits).toBe(0)
        expect(compareClaimWeek([date], pickup, pin, run, now)).toMatchObject({ fits: 1, losses: [] })
        date.bench = [{ ...pin, injuryStatus: 'Out' }]
        expect(compareClaimWeek([date], pickup, null, run, now).fits).toBe(1)
        date.bench = [pin, { ...pin, playerId: 'Another guard' }]
        expect(compareClaimWeek([date], pickup, null, run, now).fits).toBeNull()
    })
    it('keeps a real Bench fallback, ignores cancelled games and excludes locked or pre-run losses', () => {
        const date = tuesday()
        date.starters[0].player = { ...king, lineupPin: 'bench' }
        expect(compareClaimWeek([date], pickup, king, run, now).losses[0].pin).toBe('bench')
        date.games[0].game_status_text = 'Postponed'
        date.startedTeams = ['ATL']
        expect(compareClaimWeek([date], pickup, king, run, now)).toMatchObject({ games: [], losses: [] })
        expect(compareClaimWeek(week(), pickup, reed, Date.parse('2027-01-04T08:00:00Z'), now)).toMatchObject({ fits: 0, losses: [] })
    })
    it('does not invent a replacement on a date with an unverifiable drop or conflicting Bench preference', () => {
        const date = day('2026-12-29', ['POR', 'ATL'], [slot('G', { ...king, lineupPin: 'bench' }), slot('UTIL')], [stone])
        expect(compareClaimWeek([date], pickup, null, run, now).fits).toBeNull()
        date.games[1].game_time = null
        expect(compareClaimWeek([date], pickup, king, run, now)).toMatchObject({ fits: null, games: [{ result: 'Unconfirmed' }] })
    })
    it('withholds totals when a tipoff is unknown and counts only the confirmed reschedule', () => {
        const date = tuesday()
        date.games[0].game_time = null
        expect(compareClaimWeek([date], pickup, null, run, now).fits).toBeNull()
        date.games[0].game_status_text = 'Cancelled'
        expect(compareClaimWeek([date, week()[2]], pickup, null, run, now).games).toHaveLength(1)
    })
})

const scope: ClaimScope = { accountId: 'owner', memberId: 'manager', leagueId: 'league', seasonId: 'season', playerId: pickup.playerId, dropId: null, destination: 'active' }
function fixture() {
    const context = { ...scope, seasonYear: 2026, today: '2026-12-28', weekNumber: 10, version: 12, stale: false, season: { is_current: true },
        league: { status: 'active', timezone: 'America/Los_Angeles', roster_size: 3, taxi_slots: 2, ir_slots: 2 } }
    const schedule: LeagueScheduleView = { context, schedule: [{ weekNumber: 10, matchupId: 'matchup', opponentTeamName: 'Blazers', isCurrent: true, status: 'live', myPoints: 0, opponentPoints: 0 }] }
    const editor: WeekEditor = { context, ownedMap: {}, player: { id: pickup.playerId, display_name: pickup.displayName, nba_team: 'POR', injury_status: null,
        position: 'PG', eligible_positions: ['PG'], years_exp: 3, career_regular_season_games: 180 },
        members: [{ id: 'manager', user_id: 'owner' }], taxiExitIds: [], claims: [], clearsAt: null,
        transactionState: { leagueSeasonId: 'season', weekNumber: 10, weeklyAddLimit: 4, weeklyAddCount: 3, addLimitResetsAt: '2027-01-04T05:00:00Z', addLimitMessage: null, addLimitResetsLabel: null, waiverMode: 'rolling', faabStartingBudget: 100, faabBalance: 40 },
        roster: [reed, king, stone].map(p => rosterPlayer({ id: p.rosterPlayerId, assetLocks: [], players: { ...rosterPlayer().players, id: p.playerId, display_name: p.displayName, nba_team: p.nbaTeam, position: p.position, eligible_positions: p.eligiblePositions } })) }
    return { editor, schedule }
}

describe('Waiver Claim expanded reads', () => {
    afterEach(() => { vi.useRealTimers(); setSessionOwner(null); vi.resetAllMocks() })
    it('reads only the current member’s remaining relevant dates, refreshing at the first tip and rejecting a mismatched day', async () => {
        vi.useFakeTimers({ now })
        setSessionOwner(scope.accountId)
        const { editor, schedule } = fixture()
        editor.roster = editor.roster.slice(0, 1)
        const selected = { ...scope, dropId: reed.playerId }
        const dates = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04']
        const slates = dates.map((date, i) => day(date, i === 4 ? ['CHI'] : i === 0 || i === 7 ? ['POR'] : ['DET'],
            [slot('UTIL', i === 4 ? reed : null)], i === 4 ? [] : [reed]))
        const weekDays = slates.map(s => ({ date: s.date, isToday: s.date === dates[0], hasGames: true,
            playingTeams: s.games.flatMap(g => [g.home_team, g.away_team]) }))
        const view = (i: number) => ({ ...slates[i], context: editor.context, weekDays })
        const read = vi.mocked(readScreenView)
        function supply(last: ReturnType<typeof view>) {
            vi.mocked(apiReadPost).mockResolvedValueOnce({ conflicts: [] })
            read.mockResolvedValueOnce(schedule).mockResolvedValueOnce({ ...editor, slotPlan: { slots: [{ slotType: 'UTIL', slotCount: 1 }] } })
                .mockResolvedValueOnce(view(0)).mockResolvedValueOnce(view(4)).mockResolvedValueOnce(last)
        }
        supply(view(7))
        const result = await loadClaimWeek(selected, () => true)
        expect(result.refreshAt).toBe(Date.parse('2026-12-28T23:30:00Z'))
        expect(result.comparison).toMatchObject({ fits: 1, losses: [{ date: '2027-01-01' }] })
        expect(read.mock.calls.map(([s]) => [s.memberId, s.params?.date ?? s.screen])).toEqual([
            ['manager', 'league-schedule'], ['manager', 'claim-editor'], ['manager', '2026-12-28'], ['manager', '2027-01-01'], ['manager', '2027-01-04'],
        ])
        supply({ ...view(7), games: [] })
        await expect(loadClaimWeek(selected, () => true)).rejects.toThrow('Could not confirm this week.')
        supply({ ...view(7), context: { ...editor.context, version: 13 } })
        await expect(loadClaimWeek(selected, () => true)).rejects.toThrow('Could not confirm this week.')
    })
})

describe('Waiver Claim preview limits and timing', () => {
    it('separates full without a drop from room and a corrective IR drop', () => {
        const { editor, schedule } = fixture()
        expect(checkClaim(scope, editor, schedule, now)).toMatchObject({ summary: 'Roster full' })
        editor.roster[0].is_on_ir = true
        expect(checkClaim(scope, editor, schedule, now)).toMatchObject({ summary: 'Resolve roster' })
        expect(checkClaim({ ...scope, dropId: reed.playerId }, editor, schedule, now)).toMatchObject({ outgoing: null, run })
        editor.roster.shift()
        expect(checkClaim(scope, editor, schedule, now)).toMatchObject({ outgoing: null, run })
    })
    it('waits for clearance and honors a saved league date, including late results', () => {
        const { editor, schedule } = fixture()
        editor.roster.pop()
        editor.clearsAt = '2026-12-29T08:00:01Z'
        expect(checkClaim(scope, editor, schedule, now)).toMatchObject({ run: Date.parse('2026-12-30T08:00:00Z') })
        editor.claims.push({ id: 'saved', playerId: pickup.playerId, processDate: '2026-12-31', status: 'pending' })
        const edited = { ...scope, claimId: 'saved' }
        expect(checkClaim(edited, editor, schedule, now)).toMatchObject({ run: Date.parse('2026-12-31T08:00:00Z') })
        editor.claims[0].processDate = '2026-12-28'
        expect(checkClaim(edited, editor, schedule, now)).toMatchObject({ summary: 'Waiting for claim result' })
    })
    it('never infers unlimited from absent limits, or a fresh count from an expired reset', () => {
        const { editor, schedule } = fixture()
        const state = editor.transactionState
        editor.roster.pop()
        state.weeklyAddCount = 5
        expect(checkClaim(scope, editor, schedule, now)).toMatchObject({ summary: 'Weekly add limit reached' })
        state.weeklyAddLimit = null
        state.addLimitResetsAt = '2026-12-29T05:00:00Z'
        expect(checkClaim(scope, editor, schedule, now)).toMatchObject({ refreshAt: Date.parse(state.addLimitResetsAt) })
        state.addLimitResetsAt = '2026-12-28T05:00:00Z'
        expect(() => checkClaim(scope, editor, schedule, now)).toThrow()
        state.addLimitResetsAt = '2027-01-04T05:00:00Z'
        Reflect.deleteProperty(state, 'weeklyAddLimit')
        expect(() => checkClaim(scope, editor, schedule, now)).toThrow()
    })
    it('withholds a comparison for absent injury data, duplicate rows or an unknown week', () => {
        const { editor, schedule } = fixture()
        const selected = { ...scope, dropId: reed.playerId }
        const injured = { ...editor.player, injury_status: 'Questionable' }
        expect(checkClaim(selected, { ...editor, player: injured }, schedule, now)).toMatchObject({ pickup: { injuryStatus: 'Questionable' } })
        Reflect.deleteProperty(injured, 'injury_status')
        expect(() => checkClaim(selected, { ...editor, player: injured }, schedule, now)).toThrow()
        expect(() => checkClaim(selected, { ...editor, roster: [editor.roster[0], editor.roster[0]] }, schedule, now)).toThrow()
        expect(() => checkClaim(selected, editor, { ...schedule, schedule: [] }, now)).toThrow()
    })
    it('shows reasons for ownership, locks, inactive placement and byes, rejecting stale and cross-member data', () => {
        const { editor, schedule } = fixture()
        const selected = { ...scope, dropId: reed.playerId }
        editor.ownedMap[pickup.playerId] = { teamName: 'Portland' }
        expect(checkClaim(selected, editor, schedule, now)).toMatchObject({ summary: 'Already on a roster' })
        editor.ownedMap = {}
        editor.roster[0].assetLocks = [{ assetKind: 'player', assetId: reed.playerId, sourceKind: 'trade', sourceId: 'pending', reason: 'In trade' }]
        expect(checkClaim(selected, editor, schedule, now)).toMatchObject({ summary: 'Drop unavailable' })
        editor.player.injury_status = 'Out'
        expect(checkClaim({ ...scope, destination: 'ir' }, editor, schedule, now)).toMatchObject({ summary: 'On injured reserve' })
        schedule.schedule[0].matchupId = null
        expect(checkClaim(scope, editor, schedule, now)).toMatchObject({ summary: 'No matchup this week' })
        schedule.context = { ...schedule.context, stale: true }
        expect(() => checkClaim(scope, editor, schedule, now)).toThrow()
        schedule.context = { ...schedule.context, stale: false, memberId: 'opponent' }
        expect(() => checkClaim(scope, editor, schedule, now)).toThrow()
    })
})
