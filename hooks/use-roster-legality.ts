import { useCallback, useRef, useState } from 'react'
import { useFacts } from '@/hooks/use-facts'
import { useLimitsStillHold } from '@/hooks/use-limits-still-hold'
import { useScope } from '@/hooks/use-scope'
import { useSending } from '@/hooks/use-sending'
import { decide, ROSTER_CHANGED, ROSTER_UNREAD, type Decision } from '@/lib/decision'
import { holdPwaUpdate } from '@/lib/pwa-update-guard'
import { dropPlayer, toggleIR, type RosterPlayer } from '@/lib/roster'
import { dropStillApplies, readDropRoster, type DropReason } from '@/lib/roster-drop'
import { resolveRosterAddIRConflict, swapHealthyIrWithInjured } from '@/lib/roster-add-flow'
import { getRosterProblems } from '@/lib/roster-problems'
import type { Write } from '@/lib/sending'
import { RULE_CODES, SavedUnreadError, errorCode, getErrorMessage } from '@/lib/shared/errors'
import { showAlert } from '@/lib/alert'
import { partitionRoster, rosterLocation, type RosterLimits } from '@/lib/roster-capacity'

const nameOf = (player: RosterPlayer) => player.players.display_name

export function useRosterLegality({ memberId, leagueId, limits, allowIR = true, day, onChanged }: {
    memberId?: string | null
    leagueId?: string | null
    limits: RosterLimits | null
    allowIR?: boolean
    /** The league day of the rows on screen. Its end drops the open choices, as a change of team does. */
    day?: string
    onChanged?: () => unknown
}) {
    const requestOwner = useScope(memberId, leagueId, day)
    const owner = useRef(requestOwner)
    owner.current = requestOwner
    const limitsStillHold = useLimitsStillHold(limits)
    const [snapshot, setSnapshot] = useState<{ owner: typeof requestOwner; roster: RosterPlayer[]; message?: string; limits: RosterLimits | null } | null>(null)
    const facts = useFacts({ member: memberId, league: leagueId })
    const { run: send } = useSending(memberId ? `roster:${memberId}` : null)
    const running = useRef<{ owner: typeof requestOwner; token: symbol } | null>(null)
    const current = useCallback(() => owner.current === requestOwner && requestOwner.ticket().live(), [requestOwner])
    const reads = useScope(memberId, leagueId, limits, day)
    const check = useCallback(async (knownRoster?: RosterPlayer[], message?: string, needsLimits = true) => {
        if (!memberId || !leagueId || !current() || running.current?.owner === requestOwner) return false
        if (!reads.ticket().live()) return false
        const ticket = reads.latest(current)
        const size = limits?.rosterSize ?? null
        try {
            // A saved roster can rule out a local warning, but cannot authorize a destructive choice.
            const verify = !knownRoster || Boolean(message) || getRosterProblems(knownRoster, size).length > 0
            const roster = verify ? await readDropRoster(memberId, leagueId, knownRoster) : knownRoster
            if (!ticket.live()) return false
            if (getRosterProblems(roster, size).length || message) {
                setSnapshot({ owner: requestOwner, roster, message, limits })
                return false
            }
            setSnapshot(null)
            if (knownRoster && verify) await onChanged?.()
            return ticket.live() && (!needsLimits || limits != null)
        } catch (error) {
            ticket.commit(() => {
                setSnapshot(null)
                showAlert('Check your roster', getErrorMessage(error))
            })
            return false
        }
    }, [memberId, leagueId, current, limits, requestOwner, reads, onChanged])
    const report = useCallback(async (error: unknown) => {
        if (!limits) return false
        if (![RULE_CODES.ineligibleIr, RULE_CODES.ineligibleTaxi].some(code => code === errorCode(error))) return false
        await check(undefined, getErrorMessage(error))
        return true
    }, [check, limits])
    const resolve = useCallback(async (decision: Decision, change: () => Promise<unknown>, drop: { target: RosterPlayer; reason: DropReason } | undefined, hold: { end: () => void }) => {
        if (!memberId || !leagueId) return
        if (drop) {
            if (!snapshot || snapshot.owner !== requestOwner) { decision.stop(ROSTER_CHANGED); return }
            if (rosterLocation(drop.target) === 'active' && !limitsStillHold(snapshot.limits)) {
                setSnapshot(null)
                return
            }
        }
        const visit = requestOwner.ticket(current)
        const ticket = reads.latest(visit.live)
        const token = Symbol('roster-resolution')
        running.current = { owner: requestOwner, token }
        const release = drop ? holdPwaUpdate('roster drop') : undefined
        hold.end = () => {
            release?.()
            if (running.current?.token === token) running.current = null
        }
        const size = (limits ?? snapshot?.limits)?.rosterSize ?? null
        const publish = (roster: RosterPlayer[], failure?: unknown) => {
            const problems = getRosterProblems(roster, size)
            const rejected = failure !== undefined && (!drop || dropStillApplies(roster, size, drop.target, drop.reason))
            const message = rejected ? snapshot?.message : undefined
            setSnapshot(problems.length ? { owner: requestOwner, roster, limits, message } : null)
            if (problems.length && rejected) decision.fail(failure, true)
        }
        let refresh = true
        let saved = false
        let failure: unknown
        try {
            if (drop) {
                const rows = await readDropRoster(memberId, leagueId, snapshot?.roster)
                if (!decision.stands()) return
                if (rosterLocation(drop.target) === 'active' && !limitsStillHold(snapshot?.limits ?? null)) { ticket.commit(() => setSnapshot(null)); return }
                if (!dropStillApplies(rows, size, drop.target, drop.reason)) {
                    ticket.commit(() => publish(rows))
                    decision.stop(ROSTER_CHANGED)
                    return
                }
            }
            try {
                if (await change() === false) { refresh = false; return }
                saved = true
            } catch (error) { failure = error }
            // The write can commit without a reply. Never restore the pre-write choices on error.
            if (!ticket.live()) {
                if (failure !== undefined) decision.fail(failure)
                return
            }
            const rows = await readDropRoster(memberId, leagueId, snapshot?.roster)
            if (!ticket.commit(() => publish(rows, failure)) && failure !== undefined) decision.fail(failure)
        } catch {
            if (!ticket.commit(() => {
                setSnapshot(null)
                showAlert('Check your roster', 'Your latest roster did not load. Check it before you make another change.')
            })) decision.fail(saved ? new SavedUnreadError() : failure ?? new Error(ROSTER_UNREAD))
        } finally {
            if (!ticket.live()) visit.commit(() => setSnapshot(previous => previous === snapshot ? null : previous))
            hold.end()
            if (visit.live() && refresh) {
                try { await onChanged?.() } catch (error) { visit.commit(() => showAlert('Error', getErrorMessage(error))) }
            }
        }
    }, [current, reads, limits, limitsStillHold, memberId, leagueId, snapshot, requestOwner, onChanged])
    const ask = (action: string, players: RosterPlayer[], change: (decision: Decision, write: Write) => Promise<unknown>, drop?: { target: RosterPlayer; reason: DropReason }, place = drop !== undefined) => {
        const decision = decide(action, facts.ticket())
        // A change that waits in the queue does not keep the roster from being checked.
        const hold = { end: () => {} }
        return send(decision, players.map(player => player.id).join('+'), write => resolve(decision, () => change(decision, write), drop, hold), { place })
            .finally(() => hold.end())
    }
    const activate = async (decision: Decision, write: Write, player: RosterPlayer, drop?: RosterPlayer) => {
        if (!memberId || !leagueId) return false
        const expected = snapshot?.owner === requestOwner ? snapshot.limits : limits
        if (!limitsStillHold(expected) || !expected) { setSnapshot(null); return false }
        const result = await resolveRosterAddIRConflict({
            memberId, leagueId, write, activatePlayer: player, dropPlayer: drop, rosterSize: expected.rosterSize,
            stillValid: () => decision.stands() && limitsStillHold(expected),
        })
        if (result.status === 'stale') { if (current()) setSnapshot(null); return false }
        if (result.status === 'locked') throw new Error(result.message)
        return true
    }
    const swapWithInjured = async (decision: Decision, write: Write, healthyIrPlayer: RosterPlayer, injuredPlayer: RosterPlayer) => {
        if (!memberId || !leagueId) return false
        const expected = snapshot?.owner === requestOwner ? snapshot.limits : limits
        if (!limitsStillHold(expected) || !expected) { setSnapshot(null); return false }
        const result = await swapHealthyIrWithInjured({
            memberId, leagueId, write, healthyIrPlayer, injuredPlayer, rosterSize: expected.rosterSize,
            stillValid: () => decision.stands() && limitsStillHold(expected),
        })
        if (result.status === 'stale') { if (current()) setSnapshot(null); return false }
        if (result.status === 'locked') throw new Error(result.message)
        return true
    }
    const roster = snapshot?.owner === requestOwner ? snapshot.roster : []
    const partitioned = partitionRoster(roster)
    return {
        check,
        report,
        modalProps: {
            visible: snapshot?.owner === requestOwner,
            ineligibleIR: getRosterProblems(roster, limits?.rosterSize ?? null).flatMap(problem => problem.player ? [problem.player] : []),
            activeRoster: partitioned.active,
            rosterSize: limits?.rosterSize,
            irAvailable: limits ? partitioned.ir.length < limits.irSlots : false,
            allowIR,
            irOverLimit: limits ? (limits.irSlots === 0 || partitioned.ir.length > limits.irSlots) : false,
            serverMessage: snapshot?.owner === requestOwner ? snapshot.message : null,
            pendingPlayerName: '',
            onActivate: (player: RosterPlayer) => ask(`activate ${nameOf(player)}`, [player], (decision, write) => activate(decision, write, player)),
            onDropAndActivate: (drop: RosterPlayer, player: RosterPlayer) => ask(`drop ${nameOf(drop)} and activate ${nameOf(player)}`, [drop, player],
                (decision, write) => activate(decision, write, player, drop), { target: drop, reason: { activate: player } }),
            onSwapWithInjured: (healthyIrPlayer: RosterPlayer, injuredPlayer: RosterPlayer) => ask(`swap ${nameOf(healthyIrPlayer)} with ${nameOf(injuredPlayer)}`, [healthyIrPlayer, injuredPlayer],
                (decision, write) => swapWithInjured(decision, write, healthyIrPlayer, injuredPlayer)),
            onDrop: (player: RosterPlayer) => ask(`drop ${nameOf(player)}`, [player], (_decision, write) => write(() => dropPlayer(player.id)), { target: player, reason: 'trim' }),
            onMoveToIR: (player: RosterPlayer) => ask(`move ${nameOf(player)} to IR`, [player], (_decision, write) => write(() => toggleIR(player.id, true)), undefined, true),
            onRefresh: () => { void ask('refresh your roster', [], async () => {}) },
            onCancel: () => { reads.supersede(); setSnapshot(null) },
        },
    }
}
