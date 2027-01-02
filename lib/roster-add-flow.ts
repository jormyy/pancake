import { cachedScreenView, invalidateScreenView, readScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import type { ClaimEditorView, PlayerView, RosterView } from '@/lib/cache/view-types'
import { sessionOwner } from '@/lib/session-cache-registry'
import { currentSeasonYear } from '@/lib/shared/season'
import { assertReadActive } from '@/lib/shared/read-admission'
import { getRosterProblems, type RosterProblem } from '@/lib/roster-problems'
import { activateRosterPlayerWithOverflow, addFreeAgent, dropForResolution, getRoster, toggleIR, toggleTaxi, getTaxiExitPlayerIds, type PlayerRosterStatus, type RosterOccupancy, type RosterPlayer } from '@/lib/roster'
import { getRosterStatusChangeLockMessage } from '@/lib/roster-locks'
import { RULE_CODES, SavedUnreadError, errorCode } from '@/lib/shared/errors'
import { rosterLocation } from '@/lib/roster-capacity'

import type { MemberTransactionState } from '@/lib/league'
import type { Write } from '@/lib/sending'

export async function loadRosterAddGate(
    memberId: string,
    leagueId: string,
    excludeRosterId?: string,
    rosterSize = 20,
    includeTaxiExits = false,
    afterChange = false,
    claimPlayerId?: string,
): Promise<{ roster: RosterPlayer[]; ineligible: RosterPlayer[]; problems: RosterProblem[]; taxiExitIds: Set<string> }> {
    // A saved view stays marked clean until the version check answers, so it can still list a player who was just dropped.
    // Only the server's roster may lead to another irreversible drop.
    const cached = cleanCachedRoster(memberId, leagueId)
    let roster: RosterPlayer[]
    let taxiExitIds: Set<string>
    if (!afterChange && cached?.roster && getRosterProblems(cached.roster, rosterSize).length === 0) {
        roster = cached.roster
        taxiExitIds = includeTaxiExits && Array.isArray(cached.taxiExitPlayerIds)
            ? new Set(cached.taxiExitPlayerIds)
            : includeTaxiExits ? await getTaxiExitPlayerIds(memberId, leagueId) : new Set<string>()
    } else if (claimPlayerId && !afterChange && navigator.onLine !== false) {
        // The claim form can be drawn from this same read. Offline it would answer with the saved roster instead of the server's.
        const scope = screenScope('claim-editor', leagueId, memberId, { playerId: claimPlayerId })
        const view = await readScreenView<ClaimEditorView>(scope, { force: true })
        roster = view.roster
        taxiExitIds = new Set(includeTaxiExits ? view.taxiExitIds : [])
        // Fixing a problem changes this roster, and the reply that says so can be lost.
        if (getRosterProblems(roster, rosterSize).length > 0) invalidateScreenView(scope)
    } else {
        [roster, taxiExitIds] = await Promise.all([getRoster(memberId, leagueId), includeTaxiExits ? getTaxiExitPlayerIds(memberId, leagueId) : Promise.resolve(new Set<string>())])
        // This read has no asset locks, which the dialogs show and use to rule out swaps.
        const savedRows = new Map(cached?.roster?.map(row => [row.id, row]))
        roster = roster.map(row => ({ ...savedRows.get(row.id), ...row }))
    }
    const problems = getRosterProblems(roster, rosterSize).filter(problem => !problem.player || problem.player.id !== excludeRosterId)
    return { roster, taxiExitIds, problems, ineligible: problems.flatMap(problem => problem.player ? [problem.player] : []) }
}

function cleanCachedRoster(memberId: string, leagueId: string): RosterView | undefined {
    const owner = sessionOwner()
    if (!owner) return undefined
    try {
        const entry = cachedScreenView<RosterView>(screenScope('roster', leagueId, memberId, {}, owner))
        return entry && !entry.dirty ? entry.value : undefined
    } catch {
        return undefined
    }
}

export async function loadPickupState(
    playerId: string,
    memberId: string,
    leagueId: string,
    canRead?: () => boolean,
    pickupHint = false,
    options?: { force?: boolean; checkVersion?: boolean },
): Promise<{ status: PlayerRosterStatus; transactionState: MemberTransactionState | null; claimPending: boolean; roster: RosterOccupancy[] }> {
    assertReadActive(canRead)
    const scope = screenScope('player', leagueId, memberId, { playerId, seasonYear: currentSeasonYear(), section: 'overview' })
    const cached = options?.force ? undefined : cachedScreenView<PlayerView>(scope)
    const view = cached && !cached.dirty && !options?.checkVersion
        ? cached.value
        : options?.force ? await readScreenView<PlayerView>(scope, { force: true }) : await readScreenView<PlayerView>(scope)
    assertReadActive(canRead)
    if (view.pickup) return view.pickup
    const own = view.roster.roster.find(row => row.players.id === playerId)
    const claimPending = view.roster.claims.some(claim => claim.playerId === playerId && claim.status === 'pending')
    const ownership = (view as PlayerView & { ownership?: { memberId: string; teamName: string; isOnTaxi: boolean } | null; clearsAt?: string | null }).ownership
    const clearsAt = (view as PlayerView & { clearsAt?: string | null }).clearsAt
    const status: PlayerRosterStatus = own ? { status: 'mine', rosterPlayerId: own.id, isOnTaxi: rosterLocation(own) === 'taxi' }
        : ownership ? { status: 'taken', ownerTeamName: ownership.teamName, isOnTaxi: ownership.isOnTaxi }
        : clearsAt ? { status: 'on_waivers', logId: '', clearsAt } : { status: 'free_agent' }
    return { status, transactionState: view.roster.transactionState, claimPending, roster: view.roster.roster }

}

export async function addFreeAgentOrRequestDrop(
    memberId: string,
    leagueId: string,
    playerId: string,
    roster: RosterPlayer[],
    toIr = false,
    toTaxi = false,
): Promise<{ status: 'added' } | { status: 'roster_full'; roster: RosterPlayer[] }> {
    try {
        if (toTaxi) await addFreeAgent(memberId, leagueId, playerId, toIr, toTaxi)
        else await addFreeAgent(memberId, leagueId, playerId, toIr)
        return { status: 'added' }
    } catch (error) {
        if (errorCode(error) !== RULE_CODES.rosterFull) throw error
        return {
            status: 'roster_full',
            roster,
        }
    }
}

export type IRResolution =
    | { status: 'locked'; message: string }
    | { status: 'stale' }
    | { status: 'resolved'; roster: RosterPlayer[]; remaining: RosterPlayer[] }

type IRResolutionContext = { memberId: string; leagueId: string; write: Write; rosterSize?: number; stillValid?: () => boolean }

async function resolveIRMove({ memberId, leagueId, write, rosterSize = 20, stillValid }: IRResolutionContext,
    players: RosterPlayer[], apply: () => Promise<void>): Promise<IRResolution> {
    if (stillValid && !stillValid()) return { status: 'stale' }
    let lockMessage: string | null = null
    for (const player of players) {
        lockMessage = await getRosterStatusChangeLockMessage(player)
        if (lockMessage != null) break
    }
    if (stillValid && !stillValid()) return { status: 'stale' }
    if (lockMessage) return { status: 'locked', message: lockMessage }
    await write(apply)
    const roster = await getRoster(memberId, leagueId).catch(() => { throw new SavedUnreadError() })
    return {
        status: 'resolved',
        roster,
        remaining: getRosterProblems(roster, rosterSize).flatMap(problem => problem.player ? [problem.player] : []),
    }
}

export function resolveRosterAddIRConflict({ activatePlayer, dropPlayer, requireOverflow, ...context }: IRResolutionContext & {
    activatePlayer: RosterPlayer
    dropPlayer?: RosterPlayer
    requireOverflow?: boolean
}): Promise<IRResolution> {
    return resolveIRMove(context, [activatePlayer], async () => {
        if (dropPlayer && requireOverflow) {
            await dropForResolution(context.memberId, context.leagueId, dropPlayer, activatePlayer)
        } else if (dropPlayer) {
            await activateRosterPlayerWithOverflow(activatePlayer.id, rosterLocation(activatePlayer) === 'taxi' ? 'taxi' : 'ir', dropPlayer.id, 'drop')
        } else if (rosterLocation(activatePlayer) === 'taxi') {
            await toggleTaxi(activatePlayer.id, false)
        } else {
            await toggleIR(activatePlayer.id, false)
        }
    })
}

export function swapHealthyIrWithInjured({ healthyIrPlayer, injuredPlayer, ...context }: IRResolutionContext & {
    healthyIrPlayer: RosterPlayer
    injuredPlayer: RosterPlayer
}): Promise<IRResolution> {
    return resolveIRMove(context, [healthyIrPlayer, injuredPlayer],
        () => activateRosterPlayerWithOverflow(healthyIrPlayer.id, 'ir', injuredPlayer.id, 'ir'))
}
