import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { PlayerRow } from '@/lib/players'
import {
    toggleIR,
    dropForResolution,
    RosterPlayer,
} from '@/lib/roster'
import { addFreeAgentOrRequestDrop, loadRosterAddGate, resolveRosterAddIRConflict, swapHealthyIrWithInjured, type IRResolution } from '@/lib/roster-add-flow'
import { useAddLimitGate } from '@/hooks/use-add-limit-gate'
import { useFacts } from '@/hooks/use-facts'
import { sayLimitsLoading, useLimitsStillHold } from '@/hooks/use-limits-still-hold'
import { useScope, type ScopeTicket } from '@/hooks/use-scope'
import { useSending } from '@/hooks/use-sending'
import { isSending, type Write } from '@/lib/sending'
import { decide, ROSTER_CHANGED, ROSTER_UNREAD, type Decision } from '@/lib/decision'
import { isIREligible, isTaxiEligible } from '@pancake/core'
import { canAddToIR, hasOpenIRSlot, pickupDestinations, reportPickupError, type PickupDestination } from '@/lib/pickup'
import { showAlert, showSuccess } from '@/lib/alert'
import { getErrorMessage, QueuedError, SavedUnreadError, SendError } from '@/lib/shared/errors'
import type { MemberTransactionState } from '@/lib/league'
import { getRosterProblems } from '@/lib/roster-problems'
import { readDropRoster, dropStillApplies } from '@/lib/roster-drop'
import { partitionRoster, rosterLocation, type RosterLimits } from '@/lib/roster-capacity'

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
    const displayedPicker = useRef(dropPickerPlayer)
    displayedPicker.current = dropPickerPlayer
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
    const team = useScope(memberId, leagueId)
    const facts = useFacts({ member: memberId, league: leagueId })
    const { target: changing, run: send } = useSending(memberId ? `roster:${memberId}` : null, onChanged)
    const { addBlockedReason, explainBlock } = useAddLimitGate({ transactionState, refresh: onChanged })
    const limitsStillHold = useLimitsStillHold(knownLimits)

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
        async (player: QuickAddPlayer, lid: string, action: PickupAction, excludeRosterId?: string, afterChange = false, decision?: Decision): Promise<RosterPlayer[] | null> => {
            if (!memberId || rosterSize == null || taxiSlots == null) return null
            const generation = generationRef.current
            const identity = ownerIdentity
            try {
                const { roster, ineligible, taxiExitIds } = await loadRosterAddGate(memberId, lid, excludeRosterId, rosterSize, taxiSlots > 0, afterChange, action === 'claim' ? player.id : undefined)
                const here = isCurrent(generation, identity)
                if (!here && !decision?.stands()) return null
                if (here) taxiExits.current = taxiExitIds ?? new Set()
                if (ineligible.length > 0 || getRosterProblems(roster, rosterSize).some(problem => problem.kind === 'over_limit')) {
                    if (!here) { decision?.stop('Fix your roster first, then try again.'); return null }
                    setDropPickerPlayer(null)
                    setIrModal({ ineligible, roster, pendingPlayer: player, action, limits: knownLimits })
                    return null
                }
                return roster
            } catch (error) {
                if (isCurrent(generation, identity)) showAlert('Error', getErrorMessage(error))
                else decision?.fail(error)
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

    const addFreeAgent = useCallback(async (player: QuickAddPlayer, lid: string, roster: RosterPlayer[], decision: Decision, write: Write, toTaxi = false) => {
        if (!memberId || !decision.stands() || !limitsStillHold(knownLimits)) return
        const generation = generationRef.current
        const identity = ownerIdentity
        setAdding(player.id)
        try {
            const toIr = !toTaxi && allowIR && irSlots != null && canAddToIR(player.injury_status, roster, irSlots)
            const result = await write(() => toTaxi ? addFreeAgentOrRequestDrop(memberId, lid, player.id, roster, false, true)
                : addFreeAgentOrRequestDrop(memberId, lid, player.id, roster, toIr))
            if (!isCurrent(generation, identity)) {
                if (result.status === 'roster_full') decision.stop('Your roster is full. Choose someone to drop and try again.')
                return
            }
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
            if (isCurrent(generation, identity) && !(e instanceof SendError)) report(e, player)
            else decision.fail(e)
        } finally {
            if (isCurrent(generation, identity)) setAdding((current) => current === player.id ? null : current)
        }
    }, [memberId, ownerIdentity, onChanged, isCurrent, report, allowIR, irSlots, knownLimits, limitsStillHold])

    const beginAdd = useCallback(async (player: QuickAddPlayer, lid: string, roster: RosterPlayer[], write: Write) => {
        if (rosterSize == null || irSlots == null || taxiSlots == null) return
        const toIr = allowIR && canAddToIR(player.injury_status, roster, irSlots)
        const canTaxi = !toIr && taxiSlots > partitionRoster(roster).taxi.length
            && isTaxiEligible(player.years_exp ?? null, player.career_regular_season_games ?? null) && !taxiExits.current.has(player.id)
        setTaxiAvailable(canTaxi)
        if (!canTaxi) { await addFreeAgent(player, lid, roster, decide(`add ${player.display_name}`, facts.ticket()), write); return }
        const active = partitionRoster(roster).active
        setPlacementRoster(roster)
        setMyRoster(active.length >= rosterSize ? roster : [])
        setDropPickerPlayer(player)
        setOpenIR(allowIR && hasOpenIRSlot(roster, irSlots))
    }, [allowIR, irSlots, taxiSlots, rosterSize, addFreeAgent, facts])

    const continueAfterIRResolution = useCallback(async (lid: string, roster: RosterPlayer[], remaining: RosterPlayer[], write: Write) => {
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
        if (!knownLimits) {
            onChanged()
            sayLimitsLoading()
            return
        }
        await beginAdd(pendingPlayer, lid, roster, write)
    }, [irModal, beginAdd, explainBlock, onClaimInstead, onChanged, rosterSize, knownLimits])

    const resolutionTicket = useCallback(() => {
        const generation = generationRef.current
        return team.ticket(() => isCurrent(generation, ownerIdentity) && displayedResolution.current === irModal)
    }, [team, isCurrent, ownerIdentity, irModal])
    // An attempted change can outdate the listed roster even when it reports a failure, because its reply may be lost.
    // The dialog's choices include irreversible drops, so they come from the server's roster or the dialog closes.
    const closeUnreadableRoster = useCallback((failure?: unknown) => {
        setIrModal(null)
        onChanged()
        showAlert('Check your roster', failure === undefined
            ? 'Your latest roster did not load. Check it before you make another change.' : getErrorMessage(failure))
    }, [onChanged])
    // Whoever the dialog was making room for is not added or claimed by itself once the queue moves on.
    const stopAtQueue = useCallback((ticket: ScopeTicket, error: QueuedError) => {
        ticket.commit(() => setIrModal(null))
        if (irModal) decide(`${irModal.action} ${irModal.pendingPlayer.display_name}`).fail(error)
    }, [irModal])
    const recheckResolution = useCallback(async (size: number, decision: Decision, write: Write, failure?: unknown) => {
        if (!memberId || !leagueId) return
        const ticket = team.latest()
        let gate: Awaited<ReturnType<typeof loadRosterAddGate>>
        try {
            gate = await loadRosterAddGate(memberId, leagueId, undefined, size, false, true)
        } catch {
            ticket.commit(() => closeUnreadableRoster(failure))
            return
        }
        if (!ticket.live()) return
        if (failure !== undefined && getRosterProblems(gate.roster, size).length > 0) decision.fail(failure, true)
        await continueAfterIRResolution(leagueId, gate.roster, gate.ineligible, write)
    }, [memberId, leagueId, team, closeUnreadableRoster, continueAfterIRResolution])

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
            if (!roster || !isCurrent(generation, identity) || displayedPicker.current !== dropPickerPlayer || !limitsStillHold(knownLimits)) return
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
        const decision = decide(`add ${dropPickerPlayer.display_name}`, facts.ticket())
        setDropping(rosterPlayer.id)
        const opened = team.ticket(() => isCurrent(generation, identity))
        const waiting = await send(decision, `${dropPickerPlayer.id}+${rosterPlayer.id}`, async write => {
            try {
                await write(() => toggleIR(rosterPlayer.id, true), { more: true })
                if (isCurrent(generation, identity)) { setDropPickerPlayer(null); onChanged() }
                const roster = await checkIR(dropPickerPlayer, leagueId, 'add', undefined, true, decision)
                if (roster) await addFreeAgent(dropPickerPlayer, leagueId, roster, decision, write)
            } catch (error) {
                if (isCurrent(generation, identity) && !(error instanceof SendError)) report(error, dropPickerPlayer)
                else decision.fail(error)
            }
        }, { place: true })
        opened.commit(() => {
            setDropping(null)
            if (waiting) setDropPickerPlayer(null)
        })
    }, [memberId, leagueId, dropPickerPlayer, ownsState, rosterSize, taxiSlots, irSlots, explainBlock, ownerIdentity, isCurrent, onChanged, checkIR, addFreeAgent, report, team, facts, send])

    const runIRResolution = useCallback(async (decision: Decision, write: Write, resolve: (context: { memberId: string; leagueId: string; write: Write; rosterSize: number; stillValid: () => boolean }) => Promise<IRResolution>) => {
        if (!memberId || !leagueId) return
        const expected = irModal ? irModal.limits : knownLimits
        if (!limitsStillHold(expected) || !expected) { setIrModal(null); return }
        const ticket = resolutionTicket()
        try {
            const result = await resolve({
                memberId, leagueId, write: act => write(act, { more: true }), rosterSize: expected.rosterSize,
                stillValid: () => decision.stands() && limitsStillHold(expected),
            })
            if (result.status === 'locked') decision.say('Roster locked', result.message)
            if (!ticket.live()) return
            if (result.status === 'stale') setIrModal(null)
            else if (result.status === 'resolved') {
                await continueAfterIRResolution(leagueId, result.roster, result.remaining, write)
            }
        } catch (error) {
            if (error instanceof QueuedError) stopAtQueue(ticket, error)
            else if (ticket.live()) await recheckResolution(expected.rosterSize, decision, write, error instanceof SavedUnreadError ? undefined : error)
            else decision.fail(error)
        }
    }, [memberId, leagueId, continueAfterIRResolution, recheckResolution, resolutionTicket, stopAtQueue, irModal, knownLimits, limitsStillHold])

    // Once its change is saved, the dialog goes on to add the player who was waiting for it.
    const withPending = useCallback((...ids: string[]) => [...ids, ...(irModal ? [irModal.pendingPlayer.id] : [])].join('+'), [irModal])
    const handleIRActivate = useCallback((activatePlayer: RosterPlayer) => {
        const decision = decide(`activate ${activatePlayer.players.display_name}`, facts.ticket())
        return send(decision, withPending(activatePlayer.id), write => runIRResolution(decision, write, context => resolveRosterAddIRConflict({ ...context, activatePlayer })))
    }, [runIRResolution, withPending, facts, send])
    const handleSwapWithInjured = useCallback((healthyIrPlayer: RosterPlayer, injuredPlayer: RosterPlayer) => {
        const decision = decide(`swap ${healthyIrPlayer.players.display_name} with ${injuredPlayer.players.display_name}`, facts.ticket())
        return send(decision, withPending(healthyIrPlayer.id, injuredPlayer.id), write =>
            runIRResolution(decision, write, context => swapHealthyIrWithInjured({ ...context, healthyIrPlayer, injuredPlayer })))
    }, [runIRResolution, withPending, facts, send])

    const handlePlacement = useCallback(async (toTaxi: boolean) => {
        if (!dropPickerPlayer || !leagueId || !ownsState || pendingDropAndAdd.current || explainBlock()) return
        const decision = decide(`add ${dropPickerPlayer.display_name}`, facts.ticket())
        const generation = generationRef.current
        const opened = team.ticket(() => isCurrent(generation, ownerIdentity))
        const waiting = await send(decision, dropPickerPlayer.id, async write => {
            const roster = await checkIR(dropPickerPlayer, leagueId, 'add', undefined, false, decision)
            if (roster) await addFreeAgent(dropPickerPlayer, leagueId, roster, decision, write, toTaxi)
        })
        if (waiting) opened.commit(() => setDropPickerPlayer(null))
    }, [dropPickerPlayer, leagueId, ownsState, ownerIdentity, isCurrent, explainBlock, checkIR, addFreeAgent, team, facts, send])

    const handleResolutionChange = useCallback(async (player: RosterPlayer, action: 'moveToIR' | 'trim' | { activate: RosterPlayer }) => {
        if (!memberId || !leagueId || !irModal || !ownsState || pendingDropAndAdd.current) return
        if (action === 'moveToIR') {
            if (!knownLimits) { sayLimitsLoading(); return }
            if (!limitsStillHold(knownLimits)) return
        }
        const ticket = resolutionTicket()
        const name = player.players.display_name
        const decision = decide(action === 'moveToIR' ? `move ${name} to IR` : action === 'trim' ? `drop ${name}`
            : `drop ${name} and activate ${action.activate.players.display_name}`, facts.ticket())
        const change = async (write: Write) => {
            let failure: unknown
            if (action !== 'moveToIR') {
                const needsSize = action !== 'trim' || rosterLocation(player) === 'active'
                if (needsSize && !limitsStillHold(irModal.limits)) { setIrModal(null); return }
                let rows: RosterPlayer[]
                try {
                    rows = await readDropRoster(memberId, leagueId, irModal.roster)
                } catch {
                    if (!ticket.commit(() => closeUnreadableRoster())) decision.stop(ROSTER_UNREAD)
                    return
                }
                if (!decision.stands()) return
                const size = (knownLimits ?? irModal.limits)?.rosterSize ?? null
                const needed = dropStillApplies(rows, size, player, action)
                if ((needsSize || !needed) && !limitsStillHold(irModal.limits)) {
                    ticket.commit(() => setIrModal(null))
                    return
                }
                if (!needed) {
                    if (!ticket.live()) { decision.stop(ROSTER_CHANGED); return }
                    const remaining = getRosterProblems(rows, size).flatMap(problem => problem.player ? [problem.player] : [])
                    await continueAfterIRResolution(leagueId, rows, remaining, write)
                    return
                }
                if (action !== 'trim') {
                    await runIRResolution(decision, write, context => resolveRosterAddIRConflict({
                        ...context, activatePlayer: action.activate, dropPlayer: player, requireOverflow: true,
                    }))
                    return
                }
            }
            try {
                await write(() => action === 'moveToIR' ? toggleIR(player.id, true) : dropForResolution(memberId, leagueId, player), { more: true })
            } catch (error) {
                if (error instanceof QueuedError) { stopAtQueue(ticket, error); return }
                failure = error
            }
            if (!ticket.live()) {
                if (failure !== undefined) decision.fail(failure)
                return
            }
            if (!knownLimits || !limitsStillHold(knownLimits)) {
                setIrModal(null)
                onChanged()
                if (!knownLimits) sayLimitsLoading()
                return
            }
            await recheckResolution(knownLimits.rosterSize, decision, write, failure)
        }
        await send(decision, withPending(player.id, ...(typeof action === 'string' ? [] : [action.activate.id])), change, { place: true })
    }, [memberId, leagueId, irModal, ownsState, knownLimits, limitsStillHold, onChanged,
        resolutionTicket, recheckResolution, closeUnreadableRoster, continueAfterIRResolution, runIRResolution, stopAtQueue, withPending, facts, send])

    const isAdding = useCallback((playerId: string) => ownsState && (adding === playerId || isSending(changing, playerId)), [ownsState, adding, changing])
    return useMemo(() => ({
        isAdding,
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
        ownsState, openIR, taxiAvailable, placementRoster, rosterSize, taxiSlots, irSlots, allowIR, handlePlacement, handleResolutionChange, isAdding, dropPickerPlayer, myRoster, dropping, irModal, addBlockedReason,
        handleAdd, handleClaim, handleDropAndAdd, handleMoveToIRAndAdd, handleIRActivate, handleSwapWithInjured,
    ])
}
