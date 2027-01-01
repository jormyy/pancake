import type { Confirmed } from '@/lib/confirmed-action'
import { formatLeagueTime, resolveLeagueTimezone, startOfLeagueDayUTC, todayLeague } from '@/lib/timezone'
import { assertMutationOnline } from '@/lib/shared/pwa-mutation'
import { apiPost, apiReadPost } from '@/lib/shared/api'
import { onSessionCachesCleared, sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { invalidateScreenView, type ScreenScope } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { notifyMemberClaimsChanged } from '@/lib/claim-updates'
import { dateFormatter } from '@/lib/date-format'

export type WaiverClaim = {
    id: string
    playerId: string
    playerName: string
    playerNbaId: string | null
    dropPlayerId: string | null
    dropPlayerName: string | null
    dropPlayerNbaId: string | null
    status: string
    submittedAt: string
    processDate: string
    processedAt?: string | null
    priorityAtSubmission: number
    bidAmount: number
    claimOrder: number
    clearsAt?: string | null
    toIr?: boolean
    toTaxi?: boolean
    playerTeam?: string | null
    playerPosition?: string | null
    playerInjuryStatus?: string | null
    playerYearsExp?: number | null
    playerCareerGames?: number | null
    failureReason: string | null
}

export type RosterHoldConflict = {
    tradeId: string
    version: number
    holderTeamName: string
    partnerTeamNames: string[]
    canWithdraw: boolean
    message: string
}

export function rosterHoldPartnerLabel(partnerTeamNames: string[]): string {
    if (partnerTeamNames.length === 0) return ''
    if (partnerTeamNames.length === 1) return partnerTeamNames[0]
    return `${partnerTeamNames.slice(0, -1).join(', ')} and ${partnerTeamNames[partnerTeamNames.length - 1]}`
}

export async function checkRosterHold(
    memberId: string,
    options: { addPlayerId?: string; dropPlayerIds?: string[]; toIr?: boolean; toTaxi?: boolean } = {},
): Promise<RosterHoldConflict[]> {
    const result = await apiReadPost<{ conflicts?: RosterHoldConflict[] }>('/waivers/roster-hold-check', {
        memberId,
        ...(options.addPlayerId ? { addPlayerId: options.addPlayerId } : {}),
        ...(options.dropPlayerIds?.length ? { dropPlayerIds: options.dropPlayerIds } : {}),
        ...(options.toIr ? { toIr: true } : {}),
        ...(options.toTaxi ? { toTaxi: true } : {}),
    })
    if (!Array.isArray(result.conflicts)) throw new Error('Could not check roster holds.')
    return result.conflicts
}

export async function probeRosterHoldReady(memberId: string): Promise<boolean> {
    try {
        const result = await apiReadPost<{ conflicts?: unknown }>('/waivers/roster-hold-check', { memberId })
        return Array.isArray(result.conflicts)
    } catch {
        return false
    }
}

export async function submitWaiverClaim(
    memberId: string,
    leagueId: string,
    playerId: string,
    dropPlayerId?: string,
    options: { bidAmount?: number; claimOrder?: number | null; toIr?: boolean; toTaxi?: boolean } = {},
): Promise<void> {
    assertMutationOnline()
    const generation = sessionGeneration()
    const accountId = sessionOwner()
    await apiPost('/waivers/claims', {
        memberId,
        leagueId,
        playerId,
        dropPlayerId: dropPlayerId ?? null,
        bidAmount: options.bidAmount ?? 0,
        claimOrder: options.claimOrder ?? null,
        toIr: options.toIr ?? false,
        toTaxi: options.toTaxi ?? false,
    })
    if (generation === sessionGeneration() && accountId === sessionOwner()) {
        notifyMemberClaimsChanged(memberId, { leagueId, playerId, kind: 'created' })
    }
}

export async function cancelWaiverClaim(claimId: Confirmed<'cancel'>, memberId: string, leagueId: string): Promise<void> {
    const generation = sessionGeneration()
    const accountId = sessionOwner()
    await apiPost(`/waivers/claims/${claimId}/cancel`, { memberId }, { queueLeagueId: leagueId })
    if (generation === sessionGeneration() && accountId === sessionOwner()) {
        notifyMemberClaimsChanged(memberId, { leagueId, kind: 'cancelled' })
    }
}

export type WaiverClaimEdit = { dropPlayerId: string | null; bidAmount?: number; claimOrder?: number | null; toIr?: boolean; toTaxi?: boolean }

export function claimEditChangesRosterCapacity(claim: Pick<WaiverClaim, 'dropPlayerId' | 'toIr' | 'toTaxi'>, updates: WaiverClaimEdit): boolean {
    return updates.dropPlayerId !== claim.dropPlayerId
        || (updates.toIr !== undefined && updates.toIr !== Boolean(claim.toIr))
        || (updates.toTaxi !== undefined && updates.toTaxi !== Boolean(claim.toTaxi))
}

// The edit reply confirms the write, not a new roster. A retained list can still own
// its pre-edit rows even if its cache entry was evicted while the editor was open.
const editedClaims = new Map<string, ReadonlySet<string>>()
onSessionCachesCleared(() => editedClaims.clear())

function editOwner(scope: ScreenScope) {
    return JSON.stringify([scope.accountId, scope.leagueId, scope.memberId])
}

export function unreadWaiverEdits(scope: ScreenScope) {
    return editedClaims.get(editOwner(scope))
}

export function acknowledgeWaiverEdits(scope: ScreenScope, edits: ReadonlySet<string>) {
    if (unreadWaiverEdits(scope) === edits) editedClaims.delete(editOwner(scope))
}

export async function editWaiverClaim(
    claimId: string,
    memberId: string,
    updates: WaiverClaimEdit,
    leagueId: string,
): Promise<void> {
    const generation = sessionGeneration()
    const account = sessionOwner()
    const result = await apiPost<{ ok: boolean }>(`/waivers/claims/${claimId}/edit`, {
        memberId,
        dropPlayerId: updates.dropPlayerId,
        bidAmount: updates.bidAmount ?? 0,
        ...(updates.claimOrder != null ? { claimOrder: updates.claimOrder } : {}),
        ...(updates.toIr !== undefined ? { toIr: updates.toIr } : {}),
        ...(updates.toTaxi !== undefined ? { toTaxi: updates.toTaxi } : {}),
    }, { queueLeagueId: leagueId })
    if (generation !== sessionGeneration()) return
    if (account && result?.ok === true) {
        const scope = screenScope('roster', leagueId, memberId, { section: 'waivers' }, account)
        editedClaims.set(editOwner(scope), new Set(unreadWaiverEdits(scope)).add(claimId))
        // Advance the existing read revision so an older in-flight response has to retry.
        invalidateScreenView(scope)
    }
    notifyMemberClaimsChanged(memberId, { leagueId, kind: 'edited' })
}

export async function editWaiverBid(claimId: string, memberId: string, bidAmount: number, leagueId: string): Promise<void> {
    const generation = sessionGeneration()
    const accountId = sessionOwner()
    await apiPost(`/waivers/claims/${claimId}/bid`, { memberId, bidAmount }, { queueLeagueId: leagueId })
    if (generation === sessionGeneration() && accountId === sessionOwner()) {
        notifyMemberClaimsChanged(memberId, { leagueId, kind: 'edited' })
    }
}

export async function reorderWaiverClaim(
    claimId: string,
    memberId: string,
    direction: 'up' | 'down',
    leagueId: string,
): Promise<number> {
    const generation = sessionGeneration()
    const accountId = sessionOwner()
    const result = await apiPost<{ claimOrder: number }>(`/waivers/claims/${claimId}/reorder`, {
        memberId,
        direction,
    }, { queueLeagueId: leagueId })
    if (generation === sessionGeneration() && accountId === sessionOwner()) {
        notifyMemberClaimsChanged(memberId, { leagueId, kind: 'edited' })
    }
    return result.claimOrder
}

export type WaiverPriorityRow = {
    memberId: string
    teamName: string
    displayName: string
    priority: number
}

export function claimRunAt(clearsAt: string | null, now: Date = new Date(), timezone?: string | null): Date {
    const threshold = new Date(Math.max(now.getTime(), clearsAt ? Date.parse(clearsAt) || now.getTime() : now.getTime()))
    const day = todayLeague(timezone, threshold)
    const run = startOfLeagueDayUTC(day, timezone)
    if (run.getTime() > now.getTime() && run.getTime() >= threshold.getTime()) return run
    const nextDay = new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
    return startOfLeagueDayUTC(nextDay, timezone)
}

export function claimProcessDateLabel(clearsAt: string | null, now: Date = new Date(), timezone?: string | null): string {
    return scheduledClaimLabel(todayLeague(timezone, claimRunAt(clearsAt, now, timezone)), timezone)
}

export function claimProcessWeekdayLabel(clearsAt: string | null, now: Date = new Date(), timezone?: string | null): string {
    return dateFormatter('en-US', { weekday: 'short', timeZone: resolveLeagueTimezone(timezone) }).format(claimRunAt(clearsAt, now, timezone))
}

export function claimProcessTimeLabel(clearsAt: string | null, now: Date = new Date(), timezone?: string | null): string {
    return `${claimProcessWeekdayLabel(clearsAt, now, timezone)} ${formatLeagueTime(claimRunAt(clearsAt, now, timezone), resolveLeagueTimezone(timezone))}`
}

export function scheduledClaimLabel(processDate: string, timezone?: string | null): string {
    const date = scheduledClaimRunAt(processDate, timezone)
    return `${dateFormatter('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: resolveLeagueTimezone(timezone) }).format(date)} · ${formatLeagueTime(date, resolveLeagueTimezone(timezone))}`
}

export function scheduledClaimRunAt(processDate: string, timezone?: string | null): Date {
    return startOfLeagueDayUTC(processDate, timezone)
}

export function claimResultDateLabel(claim: Pick<WaiverClaim, 'processedAt' | 'processDate'>, timezone?: string | null): string {
    const timestamp = claim.processedAt ? Date.parse(claim.processedAt) : NaN
    if (Number.isFinite(timestamp) && timestamp > 0) {
        return dateFormatter('en-US', { month: 'short', day: 'numeric', timeZone: resolveLeagueTimezone(timezone) }).format(timestamp)
    }
    return dateFormatter('en-US', { month: 'short', day: 'numeric', timeZone: resolveLeagueTimezone(timezone) }).format(scheduledClaimRunAt(claim.processDate, timezone))
}
