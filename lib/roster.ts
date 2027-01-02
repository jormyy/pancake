import type { LineupPin } from '@/lib/lineup/pins'
import type { AssetLock } from '@/lib/locked-assets'
import { assertMutationOnline, withPwaMutation } from '@/lib/shared/pwa-mutation'
import { supabase } from '@/lib/supabase'
import { getActiveSeasonId } from '@/lib/shared/season'
import { isDTD, isIREligible } from '@pancake/core'
import { apiPost } from '@/lib/shared/api'
import { rpcError } from '@/lib/shared/errors'
import { rosterLocation } from '@/lib/roster-capacity'
import type { RosterSlotType } from '@/types/database'

export { isIREligible, isDTD }

export type RosterPlayer = {
    tradeValue?: number | null
    lineupPin?: LineupPin
    assetLocks?: AssetLock[]
    id: string
    is_on_ir: boolean
    is_on_taxi: boolean
    taxi_start_season_year?: number | null
    acquired_via: string
    players: {
        id: string
        display_name: string
        nba_team: string | null
        position: string | null
        eligible_positions: string[]
        injury_status: string | null
        nba_id: string | null
        nba_draft_number: number | null
        career_regular_season_games?: number | null
        birthdate?: string | null
        years_exp: number | null
    }
}

export type PlayerRosterStatus =
    | { status: 'mine'; rosterPlayerId: string; isOnTaxi?: boolean }
    | { status: 'taken'; ownerTeamName: string; isOnTaxi?: boolean }
    | { status: 'on_waivers'; logId: string; clearsAt: string }
    | { status: 'free_agent' }

export async function getRoster(memberId: string, leagueId: string, leagueSeasonId?: string): Promise<RosterPlayer[]> {
    const rosters = await getRostersForMembers([memberId], leagueId, leagueSeasonId)
    return rosters[memberId] ?? []
}

export async function getRostersForMembers(
    memberIds: string[],
    leagueId: string,
    leagueSeasonId?: string,
): Promise<Record<string, RosterPlayer[]>> {
    const uniqueMemberIds = [...new Set(memberIds)]
    const rosters = Object.fromEntries(uniqueMemberIds.map((memberId) => [memberId, [] as RosterPlayer[]]))
    if (uniqueMemberIds.length === 0) return rosters
    const rows = async (seasonId?: string) => {
        const query = supabase
            .from('roster_players')
            .select(
                `
      id, member_id, is_on_ir, is_on_taxi, acquired_via, taxi_start_season_year,
      season:league_seasons!inner(),
      players ( id, display_name, nba_team, position, eligible_positions, injury_status, nba_id, nba_draft_number, birthdate, years_exp, career_regular_season_games )
    `,
            )
            .in('member_id', uniqueMemberIds)
        const { data, error } = await (seasonId ? query.eq('league_season_id', seasonId) : query.eq('league_id', leagueId).eq('season.is_current', true))
            .order('is_on_taxi')
            .order('is_on_ir')
        if (error) throw error
        return data ?? []
    }
    let found = await rows(leagueSeasonId)
    if (!found.length && !leagueSeasonId) {
        // No rows can also mean the league has no current season. Its latest season then holds the rosters.
        const seasonId = await getActiveSeasonId(leagueId)
        if (!seasonId) return rosters
        found = await rows(seasonId)
    }
    for (const row of found) {
        if (!row.players) continue
        const { member_id: memberId, ...rosterPlayer } = row
        rosters[memberId]?.push(rosterPlayer as RosterPlayer)
    }
    return rosters
}

export async function toggleIR(rosterPlayerId: string, isOnIR: boolean): Promise<void> {
    await apiPost('/league/roster/ir', { rosterPlayerId, isOnIR })
}

export async function toggleTaxi(rosterPlayerId: string, isOnTaxi: boolean): Promise<void> {
    await apiPost('/league/roster/taxi', { rosterPlayerId, isOnTaxi })
}

export type RosterOccupancy = Pick<RosterPlayer, 'is_on_ir' | 'is_on_taxi'>
export type OwnedEntry = { teamName: string; memberId: string; isOnIR?: boolean; isOnTaxi?: boolean }

export async function addFreeAgent(
    memberId: string,
    leagueId: string,
    playerId: string,
    toIr = false,
    toTaxi = false,
): Promise<void> {
    return withPwaMutation('addFreeAgent', async () => {
        const args = {
            p_member_id: memberId,
            p_league_id: leagueId,
            p_player_id: playerId,
            p_to_ir: toIr,
            p_to_taxi: toTaxi,
        }
        const { error } = await supabase.rpc('add_free_agent_atomic', args)

        if (error) {
            if (error.code === '23505') throw rpcError(error, 'This player is already on a roster.')
            throw rpcError(error)
        }
    })
}

export async function dropPlayer(rosterPlayerId: string, expectedLeagueSeasonId?: string, rookieDraftId?: string): Promise<void> {
    return sendDrop({
        p_roster_player_id: rosterPlayerId,
        ...(expectedLeagueSeasonId ? { p_expected_league_season_id: expectedLeagueSeasonId } : {}),
        ...(rookieDraftId ? { p_rookie_draft_id: rookieDraftId } : {}),
    })
}

export function dropForResolution(memberId: string, leagueId: string, target: RosterPlayer, activate?: RosterPlayer) {
    return sendDrop({
        p_roster_player_id: target.id,
        p_league_id: leagueId,
        p_member_id: memberId,
        p_player_id: target.players.id,
        p_drop_source: rosterLocation(target),
        ...(activate ? {
            p_activate_roster_player_id: activate.id,
            p_activate_player_id: activate.players.id,
            p_activate_source: rosterLocation(activate),
        } : {}),
    })
}

function sendDrop<Args extends { p_roster_player_id: string }>(args: Args) {
    return withPwaMutation('dropPlayer', async () => {
        assertMutationOnline()
        const { error } = await supabase.rpc('drop_player_atomic', args)
        if (error) {
            if (error.code === 'P0002') {
                throw rpcError(error, 'Could not drop player — you may not have permission or they are no longer on your roster.')
            }
            throw error
        }
    })
}

type RosterOverflowFreeAction = 'drop' | 'ir'
type RosterActivationSource = 'ir' | 'taxi'
type RosterActivationWithLineup = {
    activateRosterPlayerId: string
    activateSource: RosterActivationSource
    freeRosterPlayerId?: string | null
    freeAction?: RosterOverflowFreeAction | null
    memberId: string
    leagueId: string
    seasonId: string
    gameDate: string
    weekNumber: number
    slotType?: string | null
}

export async function activateRosterPlayerWithOverflow(
    activateRosterPlayerId: string,
    activateSource: RosterActivationSource,
    freeRosterPlayerId: string,
    freeAction: RosterOverflowFreeAction,
): Promise<void> {
    return withPwaMutation('activateRosterPlayerWithOverflow', async () => {
        const { error } = await supabase.rpc('activate_roster_player_with_overflow_atomic', {
            p_activate_roster_player_id: activateRosterPlayerId,
            p_activate_source: activateSource,
            p_free_roster_player_id: freeRosterPlayerId,
            p_free_action: freeAction,
        })

        if (error) throw rpcError(error)
    })
}

export async function activateRosterPlayerWithLineup({
    activateRosterPlayerId,
    activateSource,
    freeRosterPlayerId = null,
    freeAction = null,
    memberId,
    leagueId,
    seasonId,
    gameDate,
    weekNumber,
    slotType = null,
}: RosterActivationWithLineup): Promise<void> {
    return withPwaMutation('activateRosterPlayerWithLineup', async () => {
        const { error } = await supabase.rpc('activate_roster_player_with_lineup_atomic', {
            p_activate_roster_player_id: activateRosterPlayerId,
            p_activate_source: activateSource,
            p_free_roster_player_id: freeRosterPlayerId,
            p_free_action: freeAction,
            p_member_id: memberId,
            p_league_id: leagueId,
            p_league_season_id: seasonId,
            p_game_date: gameDate,
            p_week_number: weekNumber,
            p_slot_type: slotType as RosterSlotType | null,
        })

        if (error) throw rpcError(error)
    })
}

export async function getTaxiExitPlayerIds(memberId: string, leagueId: string): Promise<Set<string>> {
    const { data, error } = await supabase.from('league_member_taxi_exits').select('player_id')
        .eq('member_id', memberId).eq('league_id', leagueId)
    if (error) throw error
    return new Set((data ?? []).map(row => row.player_id))
}
