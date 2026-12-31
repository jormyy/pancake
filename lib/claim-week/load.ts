import { gameAvailable } from '@pancake/core'
import { readScreenView, type ScreenScope } from '@/lib/cache/screen-cache'
import type { LeagueScheduleView, LineupView } from '@/lib/cache/view-types'
import type { RosterSlotPlan } from '@/lib/lineup'
import { serverClockKnown, serverClockOffset } from '@/lib/server-clock'
import { sessionOwner } from '@/lib/session-cache-registry'
import { readsAllowed } from '@/lib/lifecycle'
import { partitionRoster } from '@/lib/roster-capacity'
import { checkRosterHold } from '@/lib/waivers'
import { checkClaim, requireWeek, weekPreview, type ClaimScope, type Preview, type WeekEditor } from './preview'

export function serverTime() {
    requireWeek(serverClockKnown())
    return Date.now() + serverClockOffset()
}

export async function loadClaimWeek(scope: ClaimScope, current: () => boolean): Promise<Preview> {
    const { accountId, leagueId, memberId, playerId, claimId, destination, dropId } = scope
    const check = () => requireWeek(current() && readsAllowed() && sessionOwner() === accountId)
    const read = <T>(screen: ScreenScope['screen'], params: Record<string, unknown>) => {
        check()
        return readScreenView<T>({ accountId, leagueId, memberId, screen, params }, { force: true })
    }
    // Let the server select today's week. A cached date from before midnight
    // must not pin a new expansion to the previous week or season.
    const schedule = await read<LeagueScheduleView>('league-schedule', {})
    const editor = await read<WeekEditor & { slotPlan: RosterSlotPlan }>('claim-editor', { playerId, claimId, skipTradeCount: true })
    check()
    const now = serverTime()
    const plan = checkClaim(scope, editor, schedule, now)
    if (!('pickup' in plan) && !plan.checkHold) return plan
    const holds = await checkRosterHold(memberId, { addPlayerId: playerId, dropPlayerIds: dropId ? [dropId] : [],
        toIr: destination === 'ir', toTaxi: destination === 'taxi' })
    check()
    if (holds.length) return { summary: 'Roster spot held for a trade', refreshAt: plan.refreshAt }
    if (!('pickup' in plan)) return plan
    const { today, version, seasonId, seasonYear, weekNumber } = editor.context
    async function lineup(date: string) {
        const view = await read<LineupView>('lineup', { date, skipOptimizer: true, skipTradeCount: true })
        check()
        const c = view.context
        requireWeek(c.stale === false && c.version === version && c.seasonId === seasonId && c.seasonYear === seasonYear
            && c.weekNumber === weekNumber && c.today === today && c.leagueId === leagueId && c.memberId === memberId
            && view.date === date && Array.isArray(view.startedTeams) && Array.isArray(view.games)
            && Array.isArray(view.bench) && Array.isArray(view.starters))
        return view
    }
    const templates = editor.slotPlan.slots.filter(slot => !['BE', 'IR'].includes(slot.slotType))
    requireWeek(templates.length && templates.some(slot => slot.slotCount > 0))
    const first = await lineup(today)
    const calendar = first.weekDays
    requireWeek(calendar.some(d => d.date === today && d.isToday))
    for (const [i, day] of calendar.entries()) {
        requireWeek(Array.isArray(day.playingTeams) && day.hasGames === (day.playingTeams.length > 0)
            && Number.isFinite(Date.parse(day.date)) && (!i || Date.parse(day.date) - Date.parse(calendar[i - 1].date) === 86_400_000))
    }
    const teams = [plan.pickup.nbaTeam!, ...(plan.outgoing ? [plan.outgoing.nbaTeam!] : [])]
    requireWeek(teams.every(team => calendar.some(day => day.playingTeams.includes(team))))
    const dates = calendar.filter(day => day.date >= today && teams.some(team => day.playingTeams.includes(team)))
    const active = partitionRoster(editor.roster).active
    const confirmed = new Set<string>()
    const days = await Promise.all(dates.map(async day => {
        const view = day.date === today ? first : await lineup(day.date)
        // The week strip includes games the daily view may omit. Such a
        // mismatch cannot prove a day off, even when the list is empty.
        const actual = view.games.flatMap(game => [game.home_team, game.away_team]).sort()
        requireWeek(view.games.every(game => game.game_date === day.date && game.nba_game_id)
            && actual.join(',') === [...day.playingTeams].sort().join(','))
        for (const game of view.games.filter(gameAvailable)) {
            requireWeek(game.nba_game_id && !confirmed.has(game.nba_game_id))
            confirmed.add(game.nba_game_id)
        }
        requireWeek(templates.every(t => view.starters.filter(slot => slot.slotType === t.slotType).length === t.slotCount)
            && view.starters.length === templates.reduce((total, slot) => total + slot.slotCount, 0))
        const present = [...view.bench, ...view.starters.flatMap(slot => slot.player ?? [])]
        requireWeek(new Set(present.map(player => player.playerId)).size === present.length
            && active.every(row => present.some(p =>
                p.rosterPlayerId === row.id && p.playerId === row.players.id && p.nbaTeam === row.players.nba_team)))
        return view
    }))
    check()
    const preview = weekPreview(plan, days, now)
    requireWeek(preview.refreshAt > serverTime())
    return preview
}
