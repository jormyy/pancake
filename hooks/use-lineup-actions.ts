import { holdPwaUpdate } from '@/lib/pwa-update-guard'
import { clearEditorDraft, readEditorDraft, saveEditorDraft } from '@/lib/editor-draft'
import { isLineupDraft } from '@/lib/lineup-draft'
import { sessionOwner } from '@/lib/session-cache-registry'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
    setPlayerSlotMoves,
    planLineupMove,
    type LineupPlayer,
    type LineupSelection,
    type LineupMoveData,
} from '@/lib/lineup'
import { activateRosterPlayerWithLineup, toggleIR } from '@/lib/roster'
import { todayET } from '@/lib/shared/dates'
import { rosterLimits, type LeagueRosterLimits, type RosterLimits } from '@/lib/roster-capacity'

import { showAlert } from '@/lib/alert'
import { useFacts } from '@/hooks/use-facts'
import { useScope } from '@/hooks/use-scope'
import { useSending } from '@/hooks/use-sending'
import { isSending, type Write } from '@/lib/sending'
import { UnconfirmedError } from '@/lib/shared/errors'
import { useLimitsStillHold } from '@/hooks/use-limits-still-hold'
import { decide, type Decision, type FactTicket } from '@/lib/decision'
import { confirmRosterActivation } from '@/lib/roster-activation-confirm'

const DAY_CHANGED = 'The day changed before it was sent. Check your lineup and try again.'
const SEASON_CHANGED = 'The season changed before it was sent. Check your lineup and try again.'

type PendingActivation = { rosterPlayerId: string; source: 'ir' | 'taxi'; slotType: string | null; limits: RosterLimits }
type LineupActionContext = {
    memberId: string
    leagueId: string
    seasonId: string
    weekNumber: number
    seasonYear: number
}

async function reloadSavedLineup(reload: () => Promise<void>, isCurrent: () => boolean): Promise<boolean> {
    try {
        await reload()
        return true
    } catch {
        if (isCurrent()) showAlert('Lineup saved', 'Your change is saved. Refresh to see the latest lineup.', 'info')
        return false
    }
}

export function useLineupActions({
    actionContext,
    actionOwner = actionContext,
    myLineup,
    league,
    selectedDate,
    startedTeams,
    reloadLineup,
}: {
    actionContext: LineupActionContext | null | undefined
    actionOwner?: Pick<LineupActionContext, 'memberId' | 'leagueId' | 'seasonId'> | null
    myLineup: LineupMoveData | null
    league: (LeagueRosterLimits & { timezone?: string }) | null
    selectedDate: string
    startedTeams: Set<string>
    reloadLineup: (date: string) => Promise<void>
}) {
    const [selected, setSelected] = useState<LineupSelection | null>(null)
    const [autoSetModalVisible, setAutoSetModalVisible] = useState(false)
    const [activationOverflowPending, setActivationOverflowPending] = useState<PendingActivation | null>(null)
    const limitsStillHold = useLimitsStillHold(rosterLimits(league))
    const ownerIdentity = actionOwner
        ? `${actionOwner.memberId}:${actionOwner.leagueId}:${actionOwner.seasonId}:${selectedDate}`
        : null
    const facts = useFacts({ member: actionOwner?.memberId, league: actionOwner?.leagueId, season: actionOwner?.seasonId })
    const reloadDay = () => selectedDate < todayET() ? undefined : reloadLineup(selectedDate)
    const slots = useSending(actionOwner ? `lineup:${actionOwner.memberId}` : null, reloadDay)
    const roster = useSending(actionOwner ? `roster:${actionOwner.memberId}` : null, reloadDay)
    const { run: sendSlots } = slots
    const { run: sendRoster } = roster
    const saving = isSending(slots.target, selectedDate) || isSending(roster.target, selectedDate)
    // Opening another day does not take back a change to this one.
    const stillToCome = useCallback((decision: Decision, planned: FactTicket) => decision.stands()
        && (planned.same() || decision.stop(SEASON_CHANGED))
        && (selectedDate >= todayET() || decision.stop(DAY_CHANGED)), [selectedDate])
    const draftScope = sessionOwner() && ownerIdentity ? `${sessionOwner()}:${ownerIdentity}` : null
    const [draftKind] = useState(() => `lineup:${typeof window === 'undefined' ? 'native' : window.location?.pathname ?? 'native'}`)
    const [restoredScope, setRestoredScope] = useState<string | null>(null)
    const recoveryReady = useRef(false)
    const previousLineup = useRef(myLineup)
    const draftScopeRef = useRef(draftScope)
    draftScopeRef.current = draftScope
    const busy = useRef(false)
    busy.current = saving || autoSetModalVisible || !!activationOverflowPending || restoredScope !== draftScope
    const canRecover = useCallback(() => recoveryReady.current && !busy.current, [])
    const hasSelection = selected !== null
    useEffect(() => hasSelection ? holdPwaUpdate('lineup selection', canRecover) : undefined, [hasSelection, canRecover])
    useEffect(() => () => { if (draftScopeRef.current) clearEditorDraft(draftKind, draftScopeRef.current) }, [draftKind])
    const renderedOwnerRef = useRef(ownerIdentity)
    const activeOwnerRef = useRef(ownerIdentity)
    const mutationGenerationRef = useRef(0)
    const [stateOwnerIdentity, setStateOwnerIdentity] = useState(ownerIdentity)
    activeOwnerRef.current = ownerIdentity
    if (renderedOwnerRef.current !== ownerIdentity) {
        renderedOwnerRef.current = ownerIdentity
        mutationGenerationRef.current += 1
    }
    const ownsActionState = stateOwnerIdentity === ownerIdentity
    const mutationIsCurrent = (generation: number, identity: string | null) =>
        mutationGenerationRef.current === generation && activeOwnerRef.current === identity
    const scope = useScope(ownerIdentity)

    useEffect(() => {
        activeOwnerRef.current = ownerIdentity
        mutationGenerationRef.current += 1
        setStateOwnerIdentity(ownerIdentity)
        setSelected(null)
        setAutoSetModalVisible(false)
        setActivationOverflowPending(null)
        return () => {
            activeOwnerRef.current = null
            mutationGenerationRef.current += 1
        }
    }, [ownerIdentity])

    useEffect(() => {
        recoveryReady.current = false
        const changed = previousLineup.current !== myLineup
        previousLineup.current = myLineup
        if (!draftScope || !myLineup) { if (changed) setSelected(null); return }
        const draft = readEditorDraft(draftKind, draftScope, isLineupDraft)
        const player = draft?.selection ? selectionPlayer(myLineup, draft.selection) : null
        const selectable = draft && player && player.playerId === draft.playerId && (!player.nbaTeam || !startedTeams.has(player.nbaTeam))
        if (restoredScope !== draftScope) {
            setSelected(selectable ? draft.selection : null)
            setRestoredScope(draftScope)
        } else if (draft?.selection ? !selectable : changed) setSelected(null)
    }, [myLineup, draftScope, draftKind, restoredScope, startedTeams])
    useEffect(() => {
        if (!draftScope || restoredScope !== draftScope || !myLineup) return
        const player = selected ? selectionPlayer(myLineup, selected) : null
        recoveryReady.current = saveEditorDraft(draftKind, draftScope, { selection: player ? selected : null, playerId: player?.playerId ?? null })
    }, [draftScope, restoredScope, myLineup, selected, draftKind, startedTeams])

    const handleTap = useCallback(async (newSel: LineupSelection) => {
        if (saving) return
        if (selectedDate < todayET()) {
            showAlert('Past lineup', 'Lineups for past days cannot be changed.', 'info')
            setSelected(null)
            return
        }

        if (!selected) {

            const player = myLineup ? selectionPlayer(myLineup, newSel) : null
            if (player?.nbaTeam && startedTeams.has(player.nbaTeam)) {
                showAlert('Lineup locked', `${player.displayName}'s game has already started. No lineup changes are allowed once a game begins.`, 'info')
                return
            }
            setSelected(newSel)
            return
        }
        if (selected.kind === newSel.kind && selected.index === newSel.index) {
            setSelected(null); return
        }
        const releaseUpdate = holdPwaUpdate('lineup interaction')
        try {
            setSelected(null)
            if (!actionContext || !myLineup || !league) return

            const plan = planLineupMove({
                lineup: myLineup,
                league,
                startedTeams,
                from: selected,
                to: newSel,
            })

            if (plan.kind === 'invalid') {
                showAlert(plan.title, plan.message, 'info')
                return
            }

            const plannedLimits = rosterLimits(league)
            if (plan.kind === 'overflow') {
                if (plannedLimits) setActivationOverflowPending({
                    rosterPlayerId: plan.rosterPlayerId,
                    source: plan.source,
                    slotType: plan.slotType,
                    limits: plannedLimits,
                })
                return
            }

            const mutationGeneration = mutationGenerationRef.current
            const mutationOwner = ownerIdentity
            const decision = decide('change your lineup', facts.ticket())
            const planned = facts.ticket('season')
            const change = async (write: Write) => {
                if (!stillToCome(decision, planned)) return
                if (plan.kind === 'activate' && !plan.freeRosterPlayerId && !limitsStillHold(plannedLimits)) return
                try {
                    if (plan.kind === 'activate') {
                        await write(() => activateRosterPlayerWithLineup({
                            activateRosterPlayerId: plan.activateRosterPlayerId,
                            activateSource: plan.activateSource,
                            freeRosterPlayerId: plan.freeRosterPlayerId,
                            freeAction: plan.freeAction,
                            memberId: actionContext.memberId,
                            leagueId: actionContext.leagueId,
                            seasonId: actionContext.seasonId,
                            gameDate: selectedDate,
                            weekNumber: actionContext.weekNumber,
                            slotType: plan.slotType,
                        }))
                    } else if (plan.kind === 'toggle-ir') {
                        await write(() => toggleIR(plan.rosterPlayerId, true))
                    } else {
                        await write(() => setPlayerSlotMoves(
                            {
                                memberId: actionContext.memberId,
                                leagueId: actionContext.leagueId,
                                seasonId: actionContext.seasonId,
                                weekNumber: actionContext.weekNumber,
                                gameDate: selectedDate,
                            },
                            plan.moves,
                        ))
                    }
                    if (mutationIsCurrent(mutationGeneration, mutationOwner)) {
                        await reloadSavedLineup(() => reloadLineup(selectedDate), () => mutationIsCurrent(mutationGeneration, mutationOwner))
                    }
                } catch (e) {
                    decision.fail(e, mutationIsCurrent(mutationGeneration, mutationOwner))
                }
            }
            const players = plan.kind === 'activate' ? [plan.activateRosterPlayerId, plan.freeRosterPlayerId] : plan.kind === 'toggle-ir' ? [plan.rosterPlayerId] : []
            const target = [selectedDate, ...players, JSON.stringify([selected, newSel])].filter(Boolean).join('+')
            const execute = () => (players.length ? sendRoster : sendSlots)(decision, target, change, { place: plan.kind === 'toggle-ir' && plan.makesRoom })
            if (plan.kind === 'activate' && plan.activateSource === 'taxi') {
                const reserve = myLineup.taxi?.find(player => player.rosterPlayerId === plan.activateRosterPlayerId)
                if (reserve) confirmRosterActivation({ source: 'taxi', reserveName: reserve.displayName }, execute)
            } else await execute()
        } finally { releaseUpdate() }
    }, [selectedDate, selected, actionContext, myLineup, league, startedTeams, reloadLineup, ownerIdentity, saving, limitsStillHold, facts, stillToCome, sendRoster, sendSlots])

    async function resolveOverflow(freeAction: 'drop' | 'ir', rosterPlayerId: string) {
        if (!activationOverflowPending || !actionContext) return
        const expectedLimits = activationOverflowPending.limits
        if (!limitsStillHold(expectedLimits)) {
            setActivationOverflowPending(null)
            return
        }
        const starterPlayers = myLineup?.starters
            .map((slot) => slot.player)
            .filter((player): player is LineupPlayer => player != null) ?? []
        const allPlayers = [
            ...starterPlayers,
            ...(myLineup?.bench ?? []),
            ...(myLineup?.ir ?? []),
            ...(myLineup?.taxi ?? []),
        ]
        const lockedPlayer = allPlayers.find(
            (player) =>
                (player.rosterPlayerId === rosterPlayerId || player.rosterPlayerId === activationOverflowPending.rosterPlayerId) &&
                player.nbaTeam &&
                startedTeams.has(player.nbaTeam),
        )
        if (lockedPlayer) {
            showAlert('Lineup locked', `${lockedPlayer.displayName}'s game has already started. No lineup changes are allowed once a game begins.`, 'info')
            return
        }
        const reserve = allPlayers.find(player => player.rosterPlayerId === activationOverflowPending.rosterPlayerId)
        const chosen = allPlayers.find(player => player.rosterPlayerId === rosterPlayerId)
        if (!reserve || !chosen) return
        const mutationGeneration = mutationGenerationRef.current
        const mutationOwner = ownerIdentity
        const decision = decide(`${freeAction === 'drop' ? `drop ${chosen.displayName}` : `move ${chosen.displayName} to IR`} and activate ${reserve.displayName}`, facts.ticket())
        const planned = facts.ticket('season')
        confirmRosterActivation({
            source: activationOverflowPending.source,
            reserveName: reserve.displayName,
            freeing: { name: chosen.displayName, action: freeAction },
        }, async () => {
            const opened = scope.ticket(() => mutationIsCurrent(mutationGeneration, mutationOwner))
            const waiting = await sendRoster(decision, `${selectedDate}+${reserve.rosterPlayerId}+${rosterPlayerId}`, async write => {
                if (!stillToCome(decision, planned)) return
                if (!limitsStillHold(expectedLimits)) {
                    setActivationOverflowPending(null)
                    return
                }
                try {
                    await write(() => activateRosterPlayerWithLineup({
                        activateRosterPlayerId: activationOverflowPending.rosterPlayerId,
                        activateSource: activationOverflowPending.source,
                        freeRosterPlayerId: rosterPlayerId,
                        freeAction,
                        memberId: actionContext.memberId,
                        leagueId: actionContext.leagueId,
                        seasonId: actionContext.seasonId,
                        gameDate: selectedDate,
                        weekNumber: actionContext.weekNumber,
                        slotType: activationOverflowPending.slotType,
                    }))
                    if (!mutationIsCurrent(mutationGeneration, mutationOwner)) return
                    setActivationOverflowPending(null)
                    await reloadSavedLineup(() => reloadLineup(selectedDate), () => mutationIsCurrent(mutationGeneration, mutationOwner))
                } catch (e) {
                    decision.fail(e, opened.live())
                    if (e instanceof UnconfirmedError) opened.commit(() => setActivationOverflowPending(null))
                }
            }, { place: true })
            if (waiting) opened.commit(() => setActivationOverflowPending(null))
        })
    }

    const handleOverflowDrop = (id: string) => resolveOverflow('drop', id)
    const handleOverflowMoveToIR = (id: string) => resolveOverflow('ir', id)

    function handleAutoSet() {
        setAutoSetModalVisible(true)
    }

    return {
        canRecover,
        selected: ownsActionState ? selected : null,
        setSelected,
        saving,
        /** For the page's own lineup changes. */
        sendSlots,
        autoSetModalVisible: ownsActionState ? autoSetModalVisible : false,
        setAutoSetModalVisible,
        activationOverflowPending: ownsActionState ? activationOverflowPending : null,
        setActivationOverflowPending,
        activationOverflowSaving: activationOverflowPending !== null && isSending(roster.target, activationOverflowPending.rosterPlayerId),
        handleTap,
        handleOverflowDrop,
        handleOverflowMoveToIR,
        handleAutoSet,
    }
}

function selectionPlayer(lineup: LineupMoveData, selection: LineupSelection): LineupPlayer | null {
    if (selection.kind === 'starter') return lineup.starters[selection.index]?.player ?? null
    if (selection.kind === 'bench') return lineup.bench[selection.index] ?? null
    if (selection.kind === 'ir') return lineup.ir?.[selection.index] ?? null
    return lineup.taxi?.[selection.index] ?? null
}
