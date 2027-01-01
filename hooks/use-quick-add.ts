import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { PlayerRow } from '@/lib/players'
import {
    toggleIR,
    dropForResolution,
    RosterPlayer,
} from '@/lib/roster'
import { addFreeAgentOrRequestDrop, loadRosterAddGate, resolveRosterAddIRConflict, swapHealthyIrWithInjured, type IRResolution } from '@/lib/roster-add-flow'
import { useAddLimitGate } from '@/hooks/use-add-limit-gate'
import { useScope } from '@/hooks/use-scope'
import { isIREligible, isTaxiEligible } from '@pancake/core'
import { canAddToIR, hasOpenIRSlot, pickupDestinations, reportPickupError, type PickupDestination } from '@/lib/pickup'
import { showAlert, showSuccess } from '@/lib/alert'
import { getErrorMessage } from '@/lib/shared/errors'
import type { MemberTransactionState } from '@/lib/league'
import { getRosterProblems } from '@/lib/roster-problems'
import { readDropRoster, dropStillApplies } from '@/lib/roster-drop'
import { partitionRoster, rosterLocation, sameRosterLimits, staleRosterLimitsNotice, type RosterLimits } from '@/lib/roster-capacity'

type QuickAddPlayer = Pick<PlayerRow, 'id' | 'display_name'> & { injury_status?: string | null; years_exp?: number | null; career_regular_season_games?: number | null }

export type PickupClaimSelection = { dropPlayerId: string; destination: PickupDestination }

type PickupAction = 'add' | 'claim'

type IRModalState = {
    ineligible: RosterPlayer[]
    roster: RosterPlayer[]
    pendingPlayer: QuickAddPlayer

    action: PickupAction
    limits: RosterLimits | null
    serverMessage?: string
} | null

type QuickAddOptions = {
    limits: RosterLimits | null
    allowIR?: boolean
    memberId: string | undefined
    leagueId: string | null

    onChanged: () => void
    transactionState?: MemberTransactionState | null

    onClaimInstead?: (player: QuickAddPlayer, selection?: PickupClaimSelection) => void
}

export function useQuickAdd({
    memberId,
    leagueId,
    limits,
    allowIR = true,
    onChanged,
    transactionState,
    onClaimInstead,
}: QuickAddOptions) {
    const rosterSize = limits?.rosterSize
    const irSlots = limits?.irSlots
    const taxiSlots = limits?.taxiSlots
    const knownLimits = useMemo(() => rosterSize != null && irSlots != null && taxiSlots != null ? { rosterSize, irSlots, taxiSlots } : null,
        [rosterSize, irSlots, taxiSlots])
    const limitsRef = useRef(knownLimits)
    limitsRef.current = knownLimits
    const [adding, setAdding] = useState<string | null>(null)
    const [dropPickerPlayer, setDropPickerPlayer] = useState<QuickAddPlayer | null>(null)
    const [myRoster, setMyRoster] = useState<RosterPlayer[]>([])
    const [openIR, setOpenIR] = useState(false)
    const [taxiAvailable, setTaxiAvailable] = useState(false)
    const [placementRoster, setPlacementRoster] = useState<RosterPlayer[]>([])
    const taxiExits = useRef(new Set<string>())
    const [dropping, setDropping] = useState<string | null>(null)
    const [irModal, setIrModal] = useState<IRModalState>(null)
    const displayedResolution = useRef(irModal)
    displayedResolution.current = irModal
    const ownerIdentity = memberId && leagueId ? `${memberId}:${leagueId}` : null
    const renderedOwnerRef = useRef(ownerIdentity)
    const activeOwnerRef = useRef(ownerIdentity)
    const generationRef = useRef(0)
    const pendingAdds = useRef(new Map<string, symbol>())
    const pendingDropAndAdd = useRef<symbol | null>(null)
    const [stateOwnerIdentity, setStateOwnerIdentity] = useState(ownerIdentity)
    activeOwnerRef.current = ownerIdentity
    if (renderedOwnerRef.current !== ownerIdentity) {
        renderedOwnerRef.current = ownerIdentity
        generationRef.current += 1
    }
    const ownsState = stateOwnerIdentity === ownerIdentity
    const isCurrent = useCallback((generation: number, identity: string | null) =>
        generationRef.current === generation && activeOwnerRef.current === identity, [])
    const { addBlockedReason, explainBlock } = useAddLimitGate({ transactionState, refresh: onChanged })
    const limitsStillHold = useCallback((expected: RosterLimits | null) => {
        if (sameRosterLimits(expected, limitsRef.current)) return true
        const notice = staleRosterLimitsNotice(limitsRef.current)
        showAlert(notice.title, notice.message)
        return false
    }, [])

    useEffect(() => {
        activeOwnerRef.current = ownerIdentity
        generationRef.current += 1
        setStateOwnerIdentity(ownerIdentity)
        setAdding(null)
        setDropPickerPlayer(null)
        setTaxiAvailable(false)
        setPlacementRoster([])
        taxiExits.current = new Set()
        setMyRoster([])
        setDropping(null)
        pendingDropAndAdd.current = null
        setIrModal(null)
        const reservations = pendingAdds.current
        return () => {
            generationRef.current += 1
            activeOwnerRef.current = null
            reservations.clear()
            pendingDropAndAdd.current = null
        }
    }, [ownerIdentity])

    const checkIR = useCallback(
        async (player: QuickAddPlayer, lid: string, action: PickupAction, excludeRosterId?: string, afterChange = false): Promise<RosterPlayer[] | null> => {
            if (!memberId || rosterSize == null || taxiSlots == null) return null
            const generation = generationRef.current
            const identity = ownerIdentity
            try {
                const { roster, ineligible, taxiExitIds } = await loadRosterAddGate(memberId, lid, excludeRosterId, rosterSize, taxiSlots > 0, afterChange, action === 'claim' ? player.id : undefined)
                if (!isCurrent(generation, identity)) return null
                taxiExits.current = taxiExitIds ?? new Set()
                if (ineligible.length > 0 || getRosterProblems(roster, rosterSize).some(problem => problem.kind === 'over_limit')) {
                    setDropPickerPlayer(null)
                    setIrModal({ ineligible, roster, pendingPlayer: player, action, limits: knownLimits })
                    return null
                }
                return roster
            } catch (error) {
                if (isCurrent(generation, identity)) showAlert('Error', getErrorMessage(error))
                return null
            }
        },
        [memberId, ownerIdentity, isCurrent, rosterSize, taxiSlots, knownLimits]
    )

    const report = useCallback((error: unknown, player?: QuickAddPlayer) => reportPickupError(error, {
        refresh: onChanged,
        onLimitReached: () => setDropPickerPlayer(null),
        claim: onClaimInstead && player ? () => onClaimInstead(player) : undefined,
        onIneligibleIr: player && leagueId
            ? (message) => { void checkIR(player, leagueId, 'add').then((roster) => {
                if (roster) { setDropPickerPlayer(null); setIrModal({ ineligible: [], roster, pendingPlayer: player, action: 'add', serverMessage: message, limits: knownLimits }) }
            }) }
            : undefined,
    }), [onChanged, onClaimInstead, leagueId, checkIR, knownLimits])

    const addFreeAgent = useCallback(async (player: QuickAddPlayer, lid: string, roster: RosterPlayer[], toTaxi = false) => {
        if (!memberId || !limitsStillHold(knownLimits)) return
        const generation = generationRef.current
        const identity = ownerIdentity
        setAdding(player.id)
        try {
            const toIr = !toTaxi && allowIR && irSlots != null && canAddToIR(player.injury_status, roster, irSlots)
            const result = toTaxi ? await addFreeAgentOrRequestDrop(memberId, lid, player.id, roster, false, true)
                : await addFreeAgentOrRequestDrop(memberId, lid, player.id, roster, toIr)
            if (!isCurrent(generation, identity)) return
            if (result.status === 'roster_full') {
                setOpenIR(allowIR && irSlots != null && hasOpenIRSlot(roster, irSlots))
                setMyRoster(result.roster)
                setPlacementRoster(roster)
                setDropPickerPlayer(player)
                return
            }
            setDropPickerPlayer(null)
            setTaxiAvailable(false)
            showSuccess('Added', `${player.display_name} added to ${toIr ? 'IR' : toTaxi ? 'taxi' : 'your roster'}.`)
            onChanged()
        } catch (e) {
            if (isCurrent(generation, identity)) report(e, player)
        } finally {
            if (isCurrent(generation, identity)) setAdding((current) => current === player.id ? null : current)
        }
    }, [memberId, ownerIdentity, onChanged, isCurrent, report, allowIR, irSlots, knownLimits, limitsStillHold])

    const beginAdd = useCallback(async (player: QuickAddPlayer, lid: string, roster: RosterPlayer[]) => {
        if (rosterSize == null || irSlots == null || taxiSlots == null) return
        const toIr = allowIR && canAddToIR(player.injury_status, roster, irSlots)
        const canTaxi = !toIr && taxiSlots > partitionRoster(roster).taxi.length
            && isTaxiEligible(player.years_exp ?? null, player.career_regular_season_games ?? null) && !taxiExits.current.has(player.id)
        setTaxiAvailable(canTaxi)
        if (!canTaxi) { await addFreeAgent(player, lid, roster); return }
        const active = partitionRoster(roster).active
        setPlacementRoster(roster)
        setMyRoster(active.length >= rosterSize ? roster : [])
        setDropPickerPlayer(player)
        setOpenIR(allowIR && hasOpenIRSlot(roster, irSlots))
    }, [allowIR, irSlots, taxiSlots, rosterSize, addFreeAgent])

    const continueAfterIRResolution = useCallback(async (lid: string, roster: RosterPlayer[], remaining: RosterPlayer[]) => {
        if (remaining.length > 0 || (rosterSize != null && getRosterProblems(roster, rosterSize).length > 0)) {
            setIrModal((prev) => prev ? { ...prev, ineligible: remaining, roster } : null)
            return
        }
        const { pendingPlayer, action } = irModal!
        setIrModal(null)
        if (action === 'claim') {
            onClaimInstead?.(pendingPlayer)
            return
        }
        if (explainBlock()) return
        await beginAdd(pendingPlayer, lid, roster)
    }, [irModal, beginAdd, explainBlock, onClaimInstead, rosterSize])

    const recheckScope = useScope(memberId, leagueId)
    const resolutionTicket = useCallback(() => {
        const generation = generationRef.current
        return recheckScope.ticket(() => isCurrent(generation, ownerIdentity) && displayedResolution.current === irModal)
    }, [recheckScope, isCurrent, ownerIdentity, irModal])
    // An attempted change can outdate the listed roster even when it reports a failure, because its reply may be lost.
    // The dialog's choices include irreversible drops, so they come from the server's roster or the dialog closes.
    const closeUnreadableRoster = useCallback((failure?: unknown) => {
        setIrModal(null)
        onChanged()
        showAlert('Check your roster', failure === undefined
            ? 'Your latest roster did not load. Check it before you make another change.' : getErrorMessage(failure))
    }, [onChanged])
    const recheckResolution = useCallback(async (size: number, failure?: unknown) => {
        if (!memberId || !leagueId) return
        const ticket = recheckScope.latest()
        let gate: Awaited<ReturnType<typeof loadRosterAddGate>>
        try {
            gate = await loadRosterAddGate(memberId, leagueId, undefined, size, false, true)
        } catch {
            ticket.commit(() => closeUnreadableRoster(failure))
            return
        }
        if (!ticket.live()) return
        if (failure !== undefined && getRosterProblems(gate.roster, size).length > 0) showAlert('Error', getErrorMessage(failure))
        await continueAfterIRResolution(leagueId, gate.roster, gate.ineligible)
    }, [memberId, leagueId, recheckScope, closeUnreadableRoster, continueAfterIRResolution])

    const handleAdd = useCallback(async (player: QuickAddPlayer) => {
        if (!memberId || !leagueId || activeOwnerRef.current !== ownerIdentity) return
        if (explainBlock()) return
        if (pendingAdds.current.has(player.id)) return
        const token = Symbol('pending-player-add')
        const generation = generationRef.current
        const identity = ownerIdentity
        pendingAdds.current.set(player.id, token)
        setAdding(player.id)
        try {
            const roster = await checkIR(player, leagueId, 'claim')
            if (roster) onClaimInstead?.(player)
        } finally {
            if (pendingAdds.current.get(player.id) === token) pendingAdds.current.delete(player.id)
            if (isCurrent(generation, identity)) setAdding((current) => current === player.id ? null : current)
        }
    }, [memberId, leagueId, ownerIdentity, checkIR, onClaimInstead, explainBlock, isCurrent])

    const handleClaim = useCallback(async (player: QuickAddPlayer) => {
        if (!memberId || !leagueId) return
        const roster = await checkIR(player, leagueId, 'claim')
        if (roster) onClaimInstead?.(player)
    }, [memberId, leagueId, checkIR, onClaimInstead])

    const handleDropAndAdd = useCallback(async (rosterPlayer: RosterPlayer, destination: PickupDestination = 'active') => {
        if (!memberId || !dropPickerPlayer || !leagueId || rosterSize == null || taxiSlots == null || irSlots == null || activeOwnerRef.current !== ownerIdentity || pendingDropAndAdd.current) return
        if (explainBlock()) {
            setDropPickerPlayer(null)
            return
        }
        const generation = generationRef.current
        const identity = ownerIdentity

        const token = Symbol('pending-drop-and-add')
        pendingDropAndAdd.current = token
        setDropping(rosterPlayer.id)
        try {
            const roster = await checkIR(dropPickerPlayer, leagueId, 'claim', rosterPlayer.id)
            if (!roster || !isCurrent(generation, identity) || !limitsStillHold(knownLimits)) return
            if (!pickupDestinations(dropPickerPlayer, roster, { rosterSize, taxiSlots, irSlots, allowIR }, taxiExits.current, rosterPlayer)[destination]) {
                showAlert('Select destination', 'This drop does not free space for an eligible pickup in that slot.')
                return
            }
            onClaimInstead?.(dropPickerPlayer, { dropPlayerId: rosterPlayer.players.id, destination })
            setDropPickerPlayer(null)
        } catch (e) {
            if (isCurrent(generation, identity)) report(e, dropPickerPlayer)
        } finally {
            if (pendingDropAndAdd.current === token) pendingDropAndAdd.current = null
            if (isCurrent(generation, identity)) setDropping(null)
        }
    }, [memberId, leagueId, ownerIdentity, dropPickerPlayer, checkIR, isCurrent, explainBlock, report, rosterSize, taxiSlots, irSlots, allowIR, onClaimInstead, knownLimits, limitsStillHold])

    const handleMoveToIRAndAdd = useCallback(async (rosterPlayer: RosterPlayer) => {
        if (!memberId || !leagueId || !dropPickerPlayer || pendingDropAndAdd.current || !ownsState || activeOwnerRef.current !== ownerIdentity) return
        if (rosterSize == null || taxiSlots == null || irSlots == null) return
        if (explainBlock()) return
        const generation = generationRef.current
        const identity = ownerIdentity
        const token = Symbol('pending-ir-and-add')
        pendingDropAndAdd.current = token
        setDropping(rosterPlayer.id)
        try {
            await toggleIR(rosterPlayer.id, true)
            if (!isCurrent(generation, identity)) return
            setDropPickerPlayer(null)
            onChanged()
            const roster = await checkIR(dropPickerPlayer, leagueId, 'add', undefined, true)
            if (roster) await addFreeAgent(dropPickerPlayer, leagueId, roster)
        } catch (error) {
            if (isCurrent(generation, identity)) report(error, dropPickerPlayer)
        } finally {
            if (pendingDropAndAdd.current === token) pendingDropAndAdd.current = null
            if (isCurrent(generation, identity)) setDropping(null)
        }
    }, [memberId, leagueId, dropPickerPlayer, ownsState, rosterSize, taxiSlots, irSlots, explainBlock, ownerIdentity, isCurrent, onChanged, checkIR, addFreeAgent, report])

    const runIRResolution = useCallback(async (resolve: (context: { memberId: string; leagueId: string; rosterSize: number; stillValid: () => boolean }) => Promise<IRResolution>) => {
        if (!memberId || !leagueId) return
        const expected = irModal ? irModal.limits : knownLimits
        if (!limitsStillHold(expected) || !expected) { setIrModal(null); return }
        const ticket = resolutionTicket()
        try {
            const result = await resolve({
                memberId, leagueId, rosterSize: expected.rosterSize,
                stillValid: () => ticket.live() && limitsStillHold(expected),
            })
            if (!ticket.live()) return
            if (result.status === 'stale') { setIrModal(null); return }
            if (result.status === 'locked') {
                showAlert('Roster locked', result.message)
            } else {
                await continueAfterIRResolution(leagueId, result.roster, result.remaining)
            }
        } catch (error) {
            if (ticket.live()) await recheckResolution(expected.rosterSize, error)
        }
    }, [memberId, leagueId, continueAfterIRResolution, recheckResolution, resolutionTicket, irModal, knownLimits, limitsStillHold])

    const handleIRActivate = useCallback((activatePlayer: RosterPlayer) =>
        runIRResolution(context => resolveRosterAddIRConflict({ ...context, activatePlayer })), [runIRResolution])
    const handleSwapWithInjured = useCallback((healthyIrPlayer: RosterPlayer, injuredPlayer: RosterPlayer) =>
        runIRResolution(context => swapHealthyIrWithInjured({ ...context, healthyIrPlayer, injuredPlayer })), [runIRResolution])

    const handlePlacement = useCallback(async (toTaxi: boolean) => {
        if (!dropPickerPlayer || !leagueId || !ownsState || pendingDropAndAdd.current || explainBlock()) return
        const token = Symbol('placement')
        pendingDropAndAdd.current = token
        try {
            const roster = await checkIR(dropPickerPlayer, leagueId, 'add')
            if (roster) await addFreeAgent(dropPickerPlayer, leagueId, roster, toTaxi)
        } finally {
            if (pendingDropAndAdd.current === token) pendingDropAndAdd.current = null
        }
    }, [dropPickerPlayer, leagueId, ownsState, explainBlock, checkIR, addFreeAgent])

    const handleResolutionChange = useCallback(async (player: RosterPlayer, action: 'moveToIR' | 'trim' | { activate: RosterPlayer }) => {
        if (!memberId || !leagueId || !irModal || !ownsState || pendingDropAndAdd.current) return
        if (action === 'moveToIR' && !limitsStillHold(knownLimits)) return
        const ticket = resolutionTicket()
        if (!ticket.live()) return
        const token = Symbol('resolution-change')
        pendingDropAndAdd.current = token
        let failure: unknown
        try {
            if (action !== 'moveToIR') {
                const needsSize = action !== 'trim' || rosterLocation(player) === 'active'
                if (needsSize && !limitsStillHold(irModal.limits)) { setIrModal(null); return }
                let rows: RosterPlayer[]
                try {
                    rows = await readDropRoster(memberId, leagueId, irModal.roster)
                } catch {
                    ticket.commit(() => closeUnreadableRoster())
                    return
                }
                if (!ticket.live()) return
                const size = knownLimits?.rosterSize ?? null
                const needed = dropStillApplies(rows, size, player, action)
                if ((needsSize || !needed) && !limitsStillHold(irModal.limits)) {
                    ticket.commit(() => setIrModal(null))
                    return
                }
                if (!needed) {
                    const remaining = getRosterProblems(rows, size).flatMap(problem => problem.player ? [problem.player] : [])
                    await continueAfterIRResolution(leagueId, rows, remaining)
                    return
                }
                if (action !== 'trim') {
                    await runIRResolution(context => resolveRosterAddIRConflict({
                        ...context, activatePlayer: action.activate, dropPlayer: player, requireOverflow: true,
                    }))
                    return
                }
            }
            try {
                if (action === 'moveToIR') await toggleIR(player.id, true)
                else await dropForResolution(memberId, leagueId, player)
            } catch (error) { failure = error }
            if (!ticket.live()) return
            const current = limitsRef.current
            if (!current || !sameRosterLimits(knownLimits, current)) {
                setIrModal(null)
                onChanged()
                const notice = staleRosterLimitsNotice(current)
                showAlert(notice.title, notice.message)
                return
            }
            await recheckResolution(current.rosterSize, failure)
        } finally {
            if (pendingDropAndAdd.current === token) pendingDropAndAdd.current = null
        }
    }, [memberId, leagueId, irModal, ownsState, knownLimits, limitsStillHold, onChanged,
        resolutionTicket, recheckResolution, closeUnreadableRoster, continueAfterIRResolution, runIRResolution])

    return useMemo(() => ({
        adding: ownsState ? adding : null,
        dropPickerPlayer: ownsState ? dropPickerPlayer : null, setDropPickerPlayer,
        myRoster: ownsState ? myRoster : [],
        dropping: ownsState ? dropping : null,
        irModal: ownsState ? irModal : null, setIrModal,
        addBlockedReason,
        taxiAvailable: ownsState && taxiAvailable,
        canAddActive: ownsState && rosterSize != null && partitionRoster(placementRoster).active.length < rosterSize,
        handleAddToTaxi: () => handlePlacement(true),
        handleAddActive: () => handlePlacement(false),
        handleResolutionDrop: (player: RosterPlayer) => handleResolutionChange(player, 'trim'),
        handleResolutionMoveToIR: (player: RosterPlayer) => handleResolutionChange(player, 'moveToIR'),
        handleAdd,
        handleClaim,
        handleDropAndAdd,
        dropDestinations: (drop: RosterPlayer) => dropPickerPlayer && rosterSize != null && taxiSlots != null && irSlots != null
            ? pickupDestinations(dropPickerPlayer, placementRoster, { rosterSize, taxiSlots, irSlots, allowIR }, taxiExits.current, drop)
            : { active: false, taxi: false, ir: false },
        handleMoveToIRAndAdd,
        irMoveCandidates: ownsState && openIR ? partitionRoster(myRoster).active.filter(player => isIREligible(player.players.injury_status)) : [],
        handleIRActivate,
        handleDropAndIRActivate: (drop: RosterPlayer, activate: RosterPlayer) => handleResolutionChange(drop, { activate }),
        handleSwapWithInjured,
    }), [
        ownsState, openIR, taxiAvailable, placementRoster, rosterSize, taxiSlots, irSlots, allowIR, handlePlacement, handleResolutionChange, adding, dropPickerPlayer, myRoster, dropping, irModal, addBlockedReason,
        handleAdd, handleClaim, handleDropAndAdd, handleMoveToIRAndAdd, handleIRActivate, handleSwapWithInjured,
    ])
}
