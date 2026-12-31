import type { ViewContext } from '@/lib/cache/screen-cache'
import type { ClaimEditorView, LeagueScheduleView, LineupView } from '@/lib/cache/view-types'
import { readAssetLocks, assetLockReason } from '@/lib/locked-assets'
import { addLimitBlockedReason, claimRosterProblems, pickupDestinations, type PickupDestination } from '@/lib/pickup'
import { rosterLimits, rosterLocation, type LeagueRosterLimits } from '@/lib/roster-capacity'
import { endOfLeagueDayUTC, resolveLeagueTimezone, todayLeague } from '@/lib/timezone'
import { claimRunAt, scheduledClaimRunAt } from '@/lib/waivers'
import { compareClaimWeek, type WeekComparison, type WeekPlayer } from './lineup'

export type ClaimScope = {
    accountId: string; memberId: string; leagueId: string; seasonId: string; playerId: string; claimId?: string
    dropId: string | null; destination: PickupDestination
}
export type WeekEditor = Pick<ClaimEditorView, 'roster' | 'members' | 'transactionState' | 'clearsAt' | 'taxiExitIds'> & {
    context: ViewContext & { league: LeagueRosterLimits & { status: string; timezone: string | null }; season: { is_current: boolean } }
    player: Pick<ClaimEditorView['player'], 'id' | 'display_name' | 'nba_team' | 'position' | 'eligible_positions' | 'injury_status' | 'years_exp' | 'career_regular_season_games'>
    claims: Pick<ClaimEditorView['claims'][number], 'id' | 'playerId' | 'status' | 'processDate'>[]
    ownedMap: Record<string, unknown>
}
export type Preview = {
    summary?: string
    message?: string
    comparison?: WeekComparison
    drop?: string
    injury?: string | null
    balance?: number
    checkHold?: boolean
    refreshAt: number
}

export function requireWeek(value: unknown): asserts value {
    if (!value) throw new Error('Could not confirm this week.')
}

function player(data: WeekEditor['player'] | WeekEditor['roster'][number]['players']): WeekPlayer {
    return { playerId: data.id, displayName: data.display_name, nbaTeam: data.nba_team, injuryStatus: data.injury_status,
        position: data.position, eligiblePositions: data.eligible_positions ?? [] }
}

export function checkClaim(scope: ClaimScope, editor: WeekEditor, schedule: LeagueScheduleView, now: number) {
    const { context, roster, transactionState: state, claims, clearsAt } = editor
    const { league } = context
    const zone = resolveLeagueTimezone(league.timezone)
    requireWeek(league.timezone === null || league.timezone === zone)
    const today = todayLeague(zone, new Date(now))
    requireWeek(editor.player.id === scope.playerId && editor.player.injury_status !== undefined
        && context.season?.is_current && context.version != null && Number.isInteger(context.seasonYear)
        && editor.members.some(member => member.id === scope.memberId && member.user_id === scope.accountId))
    for (const c of [context, schedule.context]) {
        requireWeek(c.stale === false && c.leagueId === scope.leagueId && c.memberId === scope.memberId
            && c.seasonId === scope.seasonId && c.seasonYear === context.seasonYear && c.today === today
            && c.weekNumber === context.weekNumber && c.league?.timezone === league.timezone)
    }
    const weeks = schedule.schedule.filter(row => row.isCurrent)
    const week = weeks[0]
    let refreshAt = Date.parse(endOfLeagueDayUTC(today, zone)) + 1
    const stop = (summary: string, message?: string, checkHold = false): Preview => ({ summary, message, refreshAt, checkHold,
        balance: state?.waiverMode === 'faab' && Number.isFinite(state.faabBalance) ? state.faabBalance : undefined })
    if (league.status === 'offseason') return stop('No matchup this week')
    requireWeek(weeks.length === 1 && week.weekNumber === context.weekNumber && Number.isInteger(week.weekNumber))
    if (week.status === 'skipped' || week.matchupId === null) return stop('No matchup this week')
    requireWeek(week.status === 'live' && week.matchupId && (league.status === 'active' || league.status === 'playoffs'))
    const claim = claims.find(c => c.playerId === scope.playerId && c.status === 'pending')
    if (scope.claimId && claim?.id !== scope.claimId) return stop('Claim no longer pending')
    if (!scope.claimId && claim) return stop('Claim already pending')
    requireWeek(editor.ownedMap && !Array.isArray(editor.ownedMap) && typeof editor.ownedMap === 'object')
    if (Object.hasOwn(editor.ownedMap, scope.playerId)) return stop('Already on a roster')
    requireWeek(clearsAt === null || Number.isFinite(Date.parse(clearsAt)))
    if (claim) requireWeek(/^\d{4}-\d{2}-\d{2}$/.test(claim.processDate)
        && new Date(`${claim.processDate}T12:00:00Z`).toISOString().slice(0, 10) === claim.processDate)
    const run = (claim ? scheduledClaimRunAt(claim.processDate, zone) : claimRunAt(clearsAt, new Date(now), zone)).getTime()
    if (run <= now) return stop('Waiting for claim result')
    requireWeek(Number.isFinite(run) && (!clearsAt || Date.parse(clearsAt) <= run))
    const reset = Date.parse(state?.addLimitResetsAt ?? '')
    requireWeek(state?.leagueSeasonId === scope.seasonId && reset > now)
    refreshAt = Math.min(refreshAt, run, reset)
    const { weeklyAddCount: used, weeklyAddLimit: limit, waiverMode, faabBalance } = state
    requireWeek(Number.isInteger(used) && used >= 0 && (limit === null || (Number.isInteger(limit) && limit >= 0)))
    if (limit !== null && (Math.max(0, limit - used) === 0 || addLimitBlockedReason(state, now))) return stop('Weekly add limit reached')
    requireWeek(waiverMode === 'rolling' || (waiverMode === 'faab' && Number.isFinite(faabBalance)))
    const limits = rosterLimits(league)
    requireWeek(limits && Object.values(limits).every(value => Number.isInteger(value) && value >= 0))
    requireWeek(roster.every(row => row.id && Object.hasOwn(row, 'is_on_ir') && Object.hasOwn(row, 'is_on_taxi')
        && row.players?.id && row.players.injury_status !== undefined)
        && new Set(roster.map(row => row.players.id)).size === roster.length)
    const drop = roster.find(row => row.players.id === scope.dropId)
    if (scope.dropId && !drop) return stop('Drop no longer on your roster')
    if (drop) {
        const locks = readAssetLocks(drop)
        requireWeek(locks.length === drop.assetLocks?.length)
        const blocked = assetLockReason(locks.filter(lock => lock.sourceId !== scope.claimId))
        if (blocked) return stop('Drop unavailable', blocked)
    }
    const problem = claimRosterProblems(roster, limits.rosterSize, drop)[0]
    if (problem) return stop('Resolve roster', problem.message)
    requireWeek(Array.isArray(editor.taxiExitIds))
    const choices = pickupDestinations(editor.player, roster, { ...limits, allowIR: true }, new Set(editor.taxiExitIds), drop)
    if (!choices[scope.destination]) {
        if (scope.destination === 'active' && !drop) return stop('Roster full', 'Choose a drop to compare starts.', true)
        return stop('Destination unavailable', 'Choose a different drop or destination.')
    }
    if (scope.destination !== 'active') {
        // Successful inactive placement releases an inactive drop only. An
        // active drop is conditional on the claim falling back to Active.
        const effect = drop && (rosterLocation(drop) === 'active' ? `${drop.players.display_name} stays on your roster.`
            : `Dropping ${drop.players.display_name} costs no active starts.`)
        return stop(scope.destination === 'ir' ? 'On injured reserve' : 'On taxi',
            ['No starts while inactive.', effect].filter(Boolean).join(' '), true)
    }
    const pickup = player(editor.player)
    const outgoing = drop && rosterLocation(drop) === 'active' ? player(drop.players) : null
    requireWeek(pickup.nbaTeam && (!outgoing || outgoing.nbaTeam))
    return { pickup, outgoing, drop: drop?.players.display_name, run, refreshAt, balance: waiverMode === 'faab' ? faabBalance : undefined }
}

export function weekPreview(plan: Extract<ReturnType<typeof checkClaim>, { pickup: WeekPlayer }>, days: LineupView[], now: number): Preview {
    const { pickup, outgoing, drop, balance, run } = plan
    const tips = days.flatMap(day => day.games.map(game => Date.parse(game.game_time ?? ''))).filter(tip => tip > now)
    const refreshAt = Math.min(plan.refreshAt, ...tips)
    const comparison = compareClaimWeek(days, pickup, outgoing, run, now)
    return { comparison, drop, balance, refreshAt, injury: pickup.injuryStatus }
}
