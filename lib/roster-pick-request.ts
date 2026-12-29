import { fetchUserLeagues, getLeagueMembers, hasCurrentChampion, isTradingClosed } from '@/lib/league'
import { invalidateSeasonCache } from '@/lib/shared/season'
import { getCurrentSeasonId, getPicksForMembers } from '@/lib/trades'

export type PickRequestScope = { account: string; league: string; season: string; viewer: string; owner: string }

// A roster snapshot has labels and visible locks, not authority to trade. Check the current owner, never the original owner.
export async function checkRosterPick(scope: PickRequestScope, pickId: string, members?: Awaited<ReturnType<typeof getLeagueMembers>>) {
    const { account, league, season, viewer, owner } = scope
    invalidateSeasonCache(league)
    const [teams, memberships, seasonId, picks] = await Promise.all([
        members ?? getLeagueMembers(league), fetchUserLeagues(account), getCurrentSeasonId(league),
        getPicksForMembers([owner], league, { tradeableOnly: true }),
    ])
    const live = memberships.find(row => row.id === viewer && row.leagues.id === league)?.leagues
    if (!live || seasonId !== season || !teams.some(team => team.id === viewer && team.user_id === account)) return 'changed'
    if (isTradingClosed(live) && !(live.status === 'playoffs' && !live.hasStartupAuction && live.trade_deadline && await hasCurrentChampion(league))) return 'closed'
    if (viewer === owner || !teams.some(team => team.id === owner) || !picks[owner]?.some(pick => pick.pickId === pickId)) return 'unavailable'
    return 'available'
}
