import type { Confirmed } from '@/lib/confirmed-action'
import { draftYearForSeason, lastFutureDraftYear, leagueSeasonYear, storedDraftYear, type DraftYear } from '@/lib/picks'
import { getTradePlayerValues } from '@/lib/trade-player-values'
import { readAssetLocks, type AssetLock } from '@/lib/locked-assets'
import type { Json } from '@/types/database'
import { supabase } from '@/lib/supabase'
import { apiPost, apiReadPost } from '@/lib/shared/api'
import { getRosterStatsMaps } from '@/lib/roster-stats'
import type { TradeStatus } from '@pancake/core'
import type { TradeEstimateSummary } from '@/lib/trade-estimates'
import type { TradeLegalityReason } from '@/lib/trade-legality'
import { rosterLocation } from '@/lib/roster-capacity'

export function readTradeAssetLocks(value: unknown): AssetLock[] {
    if (!value || typeof value !== 'object' || !('tradeLockedAssets' in value)) return []
    return readAssetLocks({ assetLocks: value.tradeLockedAssets })
}

type TradeRosterMove = { playerId: string; destination: 'active' | 'ir' | 'taxi' }
export type TradeRosterPlan = { taxiPlayerIds: string[]; irPlayerIds: string[]; dropPlayerIds: string[]; rosterMoves?: TradeRosterMove[] }
export type TradeRosterPreview = {
    memberId: string
    teamName: string
    roster: { playerId: string; name: string; location: 'active' | 'ir' | 'taxi' }[]
    drops: { playerId: string; name: string }[]
    moves: TradeRosterMove[]
    plan?: TradeRosterPlan
    unavailableMoves?: Record<string, string>
    unavailableDestinations?: Record<string, Partial<Record<'ir' | 'taxi', string>>>
    limits: { active: number; ir: number; taxi: number }
    error: string | null
    legal?: boolean
    reasons?: TradeLegalityReason[]
}

export async function getTradeRosterPreview(tradeId: string): Promise<TradeRosterPreview[]> {
    const result = await apiReadPost<{ teams: TradeRosterPreview[] }>(`/trades/${tradeId}/roster-preview`, {})
    return result.teams
}

type TradePlayerItem = {
    kind: 'player'
    fromTaxi?: boolean
    toIR?: boolean
    toTaxi?: boolean
    playerId: string
    playerName: string
    position: string | null
    eligiblePositions?: string[]
    nbaTeam: string | null
    nbaId?: string | null
    injuryStatus?: string | null
    yearsExp?: number | null
    nbaDraftNumber?: number | null
    careerGames?: number | null
    avgFantasyPoints?: number | null
    avgMinutesPlayed?: number | null
    fromMemberId?: string | null
    toMemberId?: string | null
}

export type TradePickItem = {
    kind: 'pick'
    pickId: string
    seasonYear: DraftYear
    round: number
    originalTeamName: string
    projectedSlot?: number | null
    draftSlot?: number | null
    fromMemberId?: string | null
    toMemberId?: string | null
}

type TradeFaabItem = {
    kind: 'faab'
    amount: number
    fromMemberId?: string | null
    toMemberId?: string | null
}

export type TradeItem = (TradePlayerItem | TradePickItem | TradeFaabItem) & { tradeValue?: number | null }
export type RoutedTradeItem = TradeItem & { fromMemberId: string; toMemberId: string }

type TradeParticipant = {
    memberId: string
    teamName: string
    sortOrder: number
    isInitiator: boolean
    dropPlayerIds?: string[]
    rosterMoves?: TradeRosterMove[]
    acceptedAt: string | null
}

export type Trade = {
    estimate?: TradeEstimateSummary | null
    estimateUnavailable?: string | null
    completionFailureReason?: string | null
    rosterFix?: { rule: string; count?: number | null; limit?: number | null; message?: string } | null
    id: string
    status: TradeStatus
    proposedAt: string
    acceptedAt: string | null
    vetoWindowExpiresAt: string | null
    completedAt: string | null
    vetoedAt: string | null
    expiresAt: string | null
    notes: string | null
    proposerMemberId: string
    proposerTeamName: string
    recipientMemberId: string
    recipientTeamName: string
    isMultiTeam: boolean
    participants: TradeParticipant[]
    parentTradeId: string | null
    counteredFromTradeId: string | null
    editedFromTradeId: string | null
    replacedByTradeId: string | null
    version: number
    proposerFaabAmount: number
    recipientFaabAmount: number
    myVetoed: boolean
    routedItems: RoutedTradeItem[]
}

export type TradePageCursor = {
    token: string
}

type TradeHistoryCursor = { proposedAt: string; tradeId: string }

export function tradeHistoryCursorToken(cursor: TradeHistoryCursor): string {
    return encodeURIComponent(JSON.stringify(cursor))
}

export function parseTradeHistoryCursor(cursor: TradePageCursor | null): TradeHistoryCursor | null {
    if (!cursor) return null
    try {
        const parsed = JSON.parse(decodeURIComponent(cursor.token)) as Partial<TradeHistoryCursor>
        if (typeof parsed.proposedAt !== 'string' || !Number.isFinite(Date.parse(parsed.proposedAt)) ||
            typeof parsed.tradeId !== 'string' || parsed.tradeId.length === 0) {
            throw new Error('invalid fields')
        }
        return { proposedAt: parsed.proposedAt, tradeId: parsed.tradeId }
    } catch {
        throw new Error('Trade history cursor is invalid.')
    }
}

export function tradeHistoryCursorFilter(cursor: TradeHistoryCursor): string {
    return `proposed_at.lt.${cursor.proposedAt},and(proposed_at.eq.${cursor.proposedAt},trade_id.lt.${cursor.tradeId})`
}

type TeamNameRow = { team_name: string | null } | null
type DraftSlotRow = { pick_in_round: number; room: { is_mock: boolean } | null }
// A practice (mock) room can be linked to league picks; only a league draft's order is a pick's real slot.
const leagueDraftSlot = (slots: DraftSlotRow[] | null | undefined) =>
    slots?.find(slot => slot.room?.is_mock === false)?.pick_in_round ?? null
type TradePickQueryRow = {
    id: string
    season_year: number
    round: number
    projected_slot: number | null
    draft_slot: DraftSlotRow[] | null
    original_owner: TeamNameRow
}
type MemberTradePickQueryRow = TradePickQueryRow & { current_owner_id: string }
const memberPickColumns = `
    id,
    current_owner_id,
    season_year,
    round,
    projected_slot,
    draft_slot:snake_draft_picks!snake_draft_picks_draft_pick_id_fkey ( pick_in_round, room:drafts!snake_draft_picks_draft_id_fkey ( is_mock ) ),
    original_owner:league_members!draft_picks_original_owner_id_fkey ( team_name )
`
const memberTradePick = (row: MemberTradePickQueryRow): TradePickItem => ({
    kind: 'pick',
    pickId: row.id,
    seasonYear: storedDraftYear(row.season_year),
    round: row.round,
    originalTeamName: row.original_owner?.team_name ?? 'Unknown',
    projectedSlot: row.projected_slot,
    draftSlot: leagueDraftSlot(row.draft_slot),
})
type TradePlayerQueryRow = {
    display_name: string | null
    position: string | null
    eligible_positions: string[] | null
    nba_team: string | null
    nba_id: string | null
    injury_status: string | null
    years_exp: number | null
    nba_draft_number: number | null
    career_regular_season_games: number | null
    roster_players?: { league_season_id: string; member_id: string; is_on_taxi: boolean; is_on_ir: boolean }[]
} | null
type TradeItemQueryRow = {
    to_ir: boolean
    to_taxi: boolean
    side: 'proposer' | 'recipient'
    player_id: string | null
    pick_id: string | null
    from_member_id: string
    to_member_id: string
    faab_amount: number | null
    players: TradePlayerQueryRow
    draft_picks: {
        season_year: number
        round: number
        projected_slot: number | null
        draft_slot: DraftSlotRow[] | null
        original_owner: TeamNameRow
    } | null
}
function parseTradeRosterMoves(value: Json | undefined): TradeRosterMove[] {
    if (!Array.isArray(value)) return []
    return value.flatMap((move) => move && typeof move === 'object' && !Array.isArray(move)
        && typeof move.playerId === 'string' && (move.destination === 'active' || move.destination === 'ir' || move.destination === 'taxi')
        ? [{ playerId: move.playerId, destination: move.destination }] : [])
}

type TradeParticipantQueryRow = {
    drop_player_ids: string[]
    roster_moves?: Json
    member_id: string
    sort_order: number
    is_initiator: boolean
    accepted_at: string | null
    league_members: TeamNameRow
}
type TradeQueryRow = {
    trade_estimates: { unavailable_reason: string | null; quote: {
        id: string; model_version: string; input_version: string; created_at: string; teams: TradeEstimateSummary['teams']; assets?: TradeEstimateSummary['assets']
    } | null } | null
    completion_failure_reason: string | null
    id: string
    league_id: string
    league_season_id: string
    status: TradeStatus
    proposed_at: string
    accepted_at: string | null
    veto_window_expires_at: string | null
    completed_at: string | null
    vetoed_at: string | null
    expires_at: string | null
    notes: string | null
    proposer_member_id: string
    recipient_member_id: string
    is_multi_team: boolean | null
    parent_trade_id: string | null
    countered_from_trade_id: string | null
    edited_from_trade_id: string | null
    replaced_by_trade_id: string | null
    version: number
    proposer_faab_amount: number
    recipient_faab_amount: number
    proposer: TeamNameRow
    recipient: TeamNameRow
    trade_vetos: { member_id: string | null }[] | null
    trade_participants: TradeParticipantQueryRow[] | null
    trade_items: TradeItemQueryRow[] | null
}

type TradeProposalOptions = {
    estimateId?: string
    rosterPlan?: TradeRosterPlan
    rosterPlans?: Record<string, TradeRosterPlan>
    requestId?: string
    notes?: string | null
    expiresAt?: string | null
    offerFaabAmount?: number
    requestFaabAmount?: number
}

export type TradeProposalPayload = {
    recipientMemberId?: string
    offerPlayerIds: string[]
    requestPlayerIds: string[]
    offerPickIds: string[]
    requestPickIds: string[]
} & TradeProposalOptions

type MultiTeamTradeRoute = {
    fromMemberId: string
    toMemberId: string
}

export type MultiTeamTradeItemPayload = MultiTeamTradeRoute & (
    | { kind: 'player'; playerId: string }
    | { kind: 'pick'; pickId: string }
    | { kind: 'faab'; faabAmount: number }
)

export type MultiTeamTradeProposalPayload = {
    participantMemberIds: string[]
    items: MultiTeamTradeItemPayload[]
} & Pick<TradeProposalOptions, 'notes' | 'expiresAt' | 'requestId' | 'rosterPlan' | 'rosterPlans' | 'estimateId'>

function multiTeamTradeWireItems(items: MultiTeamTradeItemPayload[]) {
    return items.map((item) => {
        const route = { fromMemberId: item.fromMemberId, toMemberId: item.toMemberId }
        if (item.kind === 'player') return { ...route, playerId: item.playerId }
        if (item.kind === 'pick') return { ...route, pickId: item.pickId }
        return { ...route, faabAmount: item.faabAmount }
    })
}

export type TradeBlockItem = {
    rosterLocation?: 'active' | 'ir' | 'taxi'
    id: string
    memberId: string
    teamName: string
    note: string | null
    updatedAt: string
    asset: Exclude<TradeItem, { kind: 'faab' }>
}

export async function getPicksForMembers(
    memberIds: string[],
    leagueId: string,
    options: { tradeableOnly?: boolean } = {},
): Promise<Record<string, TradePickItem[]>> {
    const uniqueMemberIds = [...new Set(memberIds)]
    const picks = Object.fromEntries(uniqueMemberIds.map((memberId) => [memberId, [] as TradePickItem[]]))
    if (uniqueMemberIds.length === 0) return picks
    const [{ data: league, error: leagueError }, { data: drafts, error: draftError }, { data, error }] = await Promise.all([
        supabase.from('leagues')
            .select('future_pick_years, league_seasons!league_seasons_league_id_fkey!inner(season_year)')
            .eq('id', leagueId).eq('league_seasons.is_current', true).single(),
        options.tradeableOnly ? supabase.from('drafts')
            .select('league_seasons!inner(season_year)')
            .eq('league_id', leagueId).eq('draft_type', 'snake').eq('is_mock', false)
            .in('status', ['in_progress', 'paused']) : { data: null, error: null },
        supabase
            .from('draft_picks')
            .select(memberPickColumns)
            .in('current_owner_id', uniqueMemberIds)
            .eq('league_id', leagueId)
            .eq('is_used', false)
            .order('season_year', { ascending: true })
            .order('round', { ascending: true }),
    ])
    if (leagueError) throw leagueError
    const currentSeason = league.league_seasons[0]?.season_year
    if (currentSeason == null) return picks
    if (error) throw error
    if (draftError) throw draftError
    const season = leagueSeasonYear(currentSeason)
    const firstYear = draftYearForSeason(season)
    const lastYear = lastFutureDraftYear(season, league.future_pick_years)
    const unavailableDraftYears = new Set<DraftYear>()
    for (const draft of drafts ?? []) unavailableDraftYears.add(draftYearForSeason(leagueSeasonYear(draft.league_seasons.season_year)))
    for (const row of (data ?? []) as MemberTradePickQueryRow[]) {
        const pick = memberTradePick(row)
        if (pick.seasonYear < firstYear || pick.seasonYear > lastYear || unavailableDraftYears.has(pick.seasonYear)) continue
        picks[row.current_owner_id]?.push(pick)
    }
    return picks
}

export async function getPicksByIds(pickIds: string[], leagueId: string): Promise<TradePickItem[]> {
    const uniquePickIds = [...new Set(pickIds)]
    if (uniquePickIds.length === 0) return []
    const { data, error } = await supabase.from('draft_picks').select(memberPickColumns)
        .eq('league_id', leagueId).in('id', uniquePickIds)
    if (error) throw error
    return ((data ?? []) as MemberTradePickQueryRow[]).map(memberTradePick)
}

export async function proposeTrade(
    memberId: string,
    leagueId: string,
    seasonId: string,
    recipientMemberId: string,
    offerPlayerIds: string[],
    requestPlayerIds: string[],
    offerPickIds: string[],
    requestPickIds: string[],
    notes?: string,
    options: Omit<TradeProposalOptions, 'notes'> = {},
): Promise<string> {
    const result = await apiPost<{ tradeId: string }>('/trades/propose', {
        ...(options.estimateId ? { estimateId: options.estimateId } : {}),
        ...(options.rosterPlan ? { rosterPlan: options.rosterPlan } : {}),
        ...(options.rosterPlans ? { rosterPlans: options.rosterPlans } : {}),
        requestId: options.requestId,
        memberId,
        leagueId,
        leagueSeasonId: seasonId,
        recipientMemberId,
        offerPlayerIds,
        requestPlayerIds,
        offerPickIds,
        requestPickIds,
        notes: notes ?? '',
        expiresAt: options.expiresAt ?? null,
        offerFaabAmount: options.offerFaabAmount ?? 0,
        requestFaabAmount: options.requestFaabAmount ?? 0,
    })

    return result.tradeId
}

function multiTeamTradeBody(memberId: string, payload: MultiTeamTradeProposalPayload) {
    return {
        ...(payload.estimateId ? { estimateId: payload.estimateId } : {}),
        ...(payload.rosterPlan ? { rosterPlan: payload.rosterPlan } : {}),
        requestId: payload.requestId,
        memberId,
        participantMemberIds: payload.participantMemberIds,
        items: multiTeamTradeWireItems(payload.items),
        notes: payload.notes ?? '',
        expiresAt: payload.expiresAt ?? null,
    }
}

export async function proposeMultiTeamTrade(
    memberId: string,
    leagueId: string,
    seasonId: string,
    payload: MultiTeamTradeProposalPayload,
): Promise<string> {
    const result = await apiPost<{ tradeId: string }>('/trades/propose-multi', {
        ...multiTeamTradeBody(memberId, payload),
        ...(payload.rosterPlans ? { rosterPlans: payload.rosterPlans } : {}),
        leagueId,
        leagueSeasonId: seasonId,
    })

    return result.tradeId
}

export async function counterMultiTeamTrade(
    tradeId: string,
    memberId: string,
    payload: MultiTeamTradeProposalPayload,
): Promise<string> {
    const result = await apiPost<{ tradeId: string }>(`/trades/${tradeId}/counter-multi`, multiTeamTradeBody(memberId, payload))

    return result.tradeId
}

export async function editMultiTeamTrade(
    tradeId: string,
    memberId: string,
    payload: MultiTeamTradeProposalPayload,
): Promise<string> {
    const result = await apiPost<{ tradeId: string }>(`/trades/${tradeId}/edit-multi`, multiTeamTradeBody(memberId, payload))

    return result.tradeId
}

export async function counterTrade(
    tradeId: string,
    memberId: string,
    payload: TradeProposalPayload,
): Promise<string> {
    const result = await apiPost<{ tradeId: string }>(`/trades/${tradeId}/counter`, {
        memberId,
        ...payload,
        notes: payload.notes ?? '',
        expiresAt: payload.expiresAt ?? null,
        offerFaabAmount: payload.offerFaabAmount ?? 0,
        requestFaabAmount: payload.requestFaabAmount ?? 0,
    })
    return result.tradeId
}

export async function editTrade(
    tradeId: string,
    memberId: string,
    payload: TradeProposalPayload,
): Promise<string> {
    const result = await apiPost<{ tradeId: string }>(`/trades/${tradeId}/edit`, {
        memberId,
        ...payload,
        notes: payload.notes ?? '',
        expiresAt: payload.expiresAt ?? null,
        offerFaabAmount: payload.offerFaabAmount ?? 0,
        requestFaabAmount: payload.requestFaabAmount ?? 0,
    })
    return result.tradeId
}

export async function setTradeRosterPlan(tradeId: string, memberId: string, plan: TradeRosterPlan) {
    const result = await apiPost<{ rosterPlan: TradeRosterPlan }>(`/trades/${tradeId}/roster-plan`, { memberId, ...plan })
    return result.rosterPlan
}

export async function setTradeTaxiDestinations(tradeId: string, memberId: string, playerIds: string[]) {
    await apiPost(`/trades/${tradeId}/taxi-destinations`, { memberId, playerIds })
}

export async function acceptTrade(
    tradeId: string,
    memberId: string,
    version: number,
    rosterPlan?: TradeRosterPlan,
): Promise<void> {
    if (!Number.isInteger(version) || version < 1) throw new Error('Reopen the offer to review the current version.')
    await apiPost(`/trades/${tradeId}/accept`, { memberId, version, ...(rosterPlan ? { rosterPlan } : {}) })
}

export async function rejectTrade(tradeId: Confirmed<'reject'>, memberId: string): Promise<void> {
    await apiPost(`/trades/${tradeId}/reject`, { memberId })
}

export async function withdrawTrade(tradeId: Confirmed<'withdraw'>, memberId: string): Promise<void> {
    await apiPost(`/trades/${tradeId}/withdraw`, { memberId })
}

export async function undoTradeAcceptance(tradeId: string, memberId: string, version: number): Promise<void> {
    await apiPost(`/trades/${tradeId}/retract-acceptance`, { memberId, version })
}

export async function vetoTrade(tradeId: Confirmed<'veto'>, memberId: string): Promise<void> {
    await apiPost(`/trades/${tradeId}/veto`, { memberId })
}

const TRADE_SELECT = `
            id,
            league_id,
            league_season_id,
            status,
            completion_failure_reason,
            proposed_at,
            accepted_at,
            veto_window_expires_at,
            completed_at,
            vetoed_at,
            expires_at,
            notes,
            proposer_member_id,
            recipient_member_id,
            is_multi_team,
            parent_trade_id,
            countered_from_trade_id,
            edited_from_trade_id,
            replaced_by_trade_id,
            version,
            proposer_faab_amount,
            recipient_faab_amount,
            trade_estimates ( unavailable_reason, quote:trade_estimate_quotes ( id, model_version, input_version, created_at, teams:analysis->teams, assets:analysis->assets ) ),
            proposer:league_members!trades_proposer_member_id_fkey ( team_name ),
            recipient:league_members!trades_recipient_member_id_fkey ( team_name ),
            trade_vetos ( member_id ),
            trade_participants (
                member_id,
                sort_order,
                is_initiator,
                accepted_at, drop_player_ids, roster_moves,
                league_members ( team_name )
            ),
            trade_items (
                id,
                side,
                player_id,
                to_taxi, to_ir,
                pick_id,
                from_member_id,
                to_member_id,
                faab_amount,
                players ( display_name, position, eligible_positions, nba_team, nba_id, injury_status, years_exp, nba_draft_number, career_regular_season_games, roster_players ( league_season_id, member_id, is_on_taxi, is_on_ir ) ),
                draft_picks (
                    season_year,
                    round,
                    projected_slot,
                    draft_slot:snake_draft_picks!snake_draft_picks_draft_pick_id_fkey ( pick_in_round, room:drafts!snake_draft_picks_draft_id_fkey ( is_mock ) ),
                    original_owner:league_members!draft_picks_original_owner_id_fkey ( team_name )
                )
            )
        `

function mapTradeRow(row: TradeQueryRow, memberId: string): Trade {
    const routedItems: RoutedTradeItem[] = []

    for (const item of row.trade_items ?? []) {
        const fromMemberId = item.from_member_id
        const toMemberId = item.to_member_id
        let tradeItem: RoutedTradeItem | null = null

        if (item.player_id != null && item.players) {
            tradeItem = {
                kind: 'player',
                fromTaxi: item.players.roster_players?.some((roster) => roster.league_season_id === row.league_season_id && roster.member_id === fromMemberId && rosterLocation(roster) === 'taxi') ?? false,
                toTaxi: item.to_taxi,
                toIR: item.to_ir,
                playerId: item.player_id,
                playerName: item.players?.display_name ?? 'Unknown',
                position: item.players?.position ?? null,
                eligiblePositions: item.players?.eligible_positions ?? (item.players?.position ? [item.players.position] : []),
                nbaTeam: item.players?.nba_team ?? null,
                nbaId: item.players?.nba_id ?? null,
                injuryStatus: item.players?.injury_status ?? null,
                yearsExp: item.players?.years_exp ?? null,
                nbaDraftNumber: item.players?.nba_draft_number ?? null,
                careerGames: item.players?.career_regular_season_games ?? null,
                fromMemberId,
                toMemberId,
            } satisfies RoutedTradeItem
        } else if (item.pick_id != null && item.draft_picks) {
            tradeItem = {
                kind: 'pick',
                pickId: item.pick_id,
                seasonYear: storedDraftYear(item.draft_picks.season_year),
                round: item.draft_picks?.round,
                originalTeamName: item.draft_picks?.original_owner?.team_name ?? 'Unknown',
                projectedSlot: item.draft_picks.projected_slot,
                draftSlot: leagueDraftSlot(item.draft_picks.draft_slot),
                fromMemberId,
                toMemberId,
            } satisfies RoutedTradeItem
        } else if ((item.faab_amount ?? 0) > 0) {
            tradeItem = {
                kind: 'faab',
                amount: item.faab_amount ?? 0,
                fromMemberId,
                toMemberId,
            } satisfies RoutedTradeItem
        }

        if (tradeItem) {
            routedItems.push(tradeItem)
        }
    }
    const participants = (row.trade_participants ?? [])
        .map((participant) => ({
            memberId: participant.member_id,
            teamName: participant.league_members?.team_name ?? 'Unknown',
            sortOrder: participant.sort_order ?? 0,
            isInitiator: participant.is_initiator ?? false,
            acceptedAt: participant.accepted_at ?? null,
            dropPlayerIds: participant.drop_player_ids ?? [],
            rosterMoves: parseTradeRosterMoves(participant.roster_moves),
        }))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.teamName.localeCompare(b.teamName))

    return {
        estimate: row.trade_estimates?.quote ? {
            quoteId: row.trade_estimates.quote.id,
            modelVersion: row.trade_estimates.quote.model_version,
            inputVersion: row.trade_estimates.quote.input_version,
            createdAt: row.trade_estimates.quote.created_at,
            teams: row.trade_estimates.quote.teams,
            assets: row.trade_estimates.quote.assets,
        } : null,
        estimateUnavailable: row.trade_estimates?.unavailable_reason ?? null,
        id: row.id,
        status: row.status,
        completionFailureReason: row.completion_failure_reason,
        proposedAt: row.proposed_at,
        acceptedAt: row.accepted_at ?? null,
        vetoWindowExpiresAt: row.veto_window_expires_at ?? null,
        completedAt: row.completed_at ?? null,
        vetoedAt: row.vetoed_at ?? null,
        expiresAt: row.expires_at ?? null,
        notes: row.notes ?? null,
        proposerMemberId: row.proposer_member_id,
        proposerTeamName: row.proposer?.team_name ?? 'Unknown',
        recipientMemberId: row.recipient_member_id,
        recipientTeamName: row.recipient?.team_name ?? 'Unknown',
        isMultiTeam: row.is_multi_team ?? false,
        participants,
        parentTradeId: row.parent_trade_id ?? null,
        counteredFromTradeId: row.countered_from_trade_id ?? null,
        editedFromTradeId: row.edited_from_trade_id ?? null,
        replacedByTradeId: row.replaced_by_trade_id ?? null,
        version: row.version,
        proposerFaabAmount: row.proposer_faab_amount ?? 0,
        recipientFaabAmount: row.recipient_faab_amount ?? 0,
        myVetoed: (row.trade_vetos ?? []).some((veto: { member_id: string | null }) => veto.member_id === memberId),
        routedItems,
    } satisfies Trade
}

function playerIdsFromItems(items: TradeItem[]): string[] {
    return items.flatMap((item) => item.kind === 'player' ? [item.playerId] : [])
}

function enrichItemsWithStats<Item extends TradeItem>(
    items: Item[],
    avgMap: Map<string, number>,
    avgStatsMap: Map<string, { avg_minutes_played: number | null }>,
): Item[] {
    return items.map((item) => {
        if (item.kind !== 'player') return item
        return {
            ...item,
            avgFantasyPoints: avgMap.get(item.playerId) ?? null,
            avgMinutesPlayed: avgStatsMap.get(item.playerId)?.avg_minutes_played ?? null,
        } as Item
    })
}

async function enrichTradesWithStats(trades: Trade[], leagueId: string): Promise<Trade[]> {
    const playerIds = [...new Set(trades.flatMap((trade) => playerIdsFromItems(trade.routedItems)))]
    if (playerIds.length === 0) return trades

    let avgMap: Map<string, number>
    let avgStatsMap: Map<string, { avg_minutes_played: number | null }>
    try {
        const stats = await getRosterStatsMaps(playerIds, leagueId)
        avgMap = stats.avgMap
        avgStatsMap = stats.avgStatsMap
    } catch (error) {
        console.warn('Could not load optional trade player averages.', error)
        return trades
    }
    return trades.map((trade) => {
        const routedItems = enrichItemsWithStats(trade.routedItems, avgMap, avgStatsMap)
        return {
            ...trade,
            routedItems,
        }
    })
}

export function isTradeVisibleOnScreen(trade: Trade, memberId: string, nowMs = Date.now()): boolean {
    const isParticipant = trade.proposerMemberId === memberId ||
        trade.recipientMemberId === memberId ||
        trade.participants.some((participant) => participant.memberId === memberId)
    if (isParticipant) return true
    return trade.status === 'accepted' &&
        trade.vetoWindowExpiresAt != null &&
        Date.parse(trade.vetoWindowExpiresAt) > nowMs
}

export async function getTradeById(tradeId: string, memberId: string): Promise<Trade | null> {
    const { data, error } = await supabase
        .from('trades')
        .select(TRADE_SELECT)
        .eq('id', tradeId)
        .maybeSingle()

    if (error) throw error
    if (!data) return null
    const row = data as TradeQueryRow
    const mapped = mapTradeRow(row, memberId)
    const values = await getTradePlayerValues(playerIdsFromItems(mapped.routedItems))
    mapped.routedItems = mapped.routedItems.map(item => item.kind === 'player' ? { ...item, tradeValue: values.get(item.playerId) ?? null } : item)
    const [trade] = await enrichTradesWithStats([mapped], row.league_id)
    return trade ?? null
}

export type OfferState = { status: string; replacedByTradeId: string | null }

/** An offer that no longer exists, or is no longer this member's to read, reads as gone. */
export async function getOfferState(tradeId: string): Promise<OfferState> {
    const { data, error } = await supabase.from('trades')
        .select('status, replaced_by_trade_id').eq('id', tradeId).maybeSingle()
    if (error) throw error
    return { status: data?.status ?? 'gone', replacedByTradeId: data?.replaced_by_trade_id ?? null }
}

export function withTradeBlockStats(
    items: TradeBlockItem[],
    avgMap: Map<string, number>,
    avgStatsMap: Map<string, { avg_minutes_played: number | null }>,
): TradeBlockItem[] {
    if (avgMap.size === 0 && avgStatsMap.size === 0) return items
    return items.map((item) => item.asset.kind === 'player'
        ? { ...item, asset: enrichItemsWithStats([item.asset], avgMap, avgStatsMap)[0] }
        : item)
}

export async function addTradeBlockItem(params: {
    memberId: string
    leagueId: string
    playerId?: string | null
    pickId?: string | null
    note?: string | null
}): Promise<string> {
    const result = await apiPost<{ tradeBlockItemId: string }>('/trades/block', {
        memberId: params.memberId,
        leagueId: params.leagueId,
        playerId: params.playerId ?? null,
        pickId: params.pickId ?? null,
        note: params.note ?? null,
    })
    return result.tradeBlockItemId
}

export async function removeTradeBlockItem(itemId: string, memberId: string): Promise<void> {
    await apiPost(`/trades/block/${itemId}/remove`, { memberId })
}

export { getCurrentSeasonId } from '@/lib/shared/season'
