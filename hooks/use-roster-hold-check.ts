import { useCallback, useEffect, useRef, useState } from 'react'
import { useFacts } from '@/hooks/use-facts'
import { useScope, type ScopeTicket } from '@/hooks/use-scope'
import { useSending } from '@/hooks/use-sending'
import { useStartsOverOnReturn } from '@/contexts/kept-tab'
import { checkRosterHold, rosterHoldPartnerLabel, type RosterHoldConflict } from '@/lib/waivers'
import { confirmAction } from '@/lib/alert'
import { decide } from '@/lib/decision'
import { errorCode, errorStatus, getErrorMessage } from '@/lib/shared/errors'

type HoldAnswer = {
    ticket: ScopeTicket
    status: 'checked' | 'legacy' | 'failed'
    conflicts: RosterHoldConflict[]
}

export function useRosterHoldCheck({
    memberId,
    ownerKey,
    addPlayerId,
    dropPlayerIds,
    toIr = false,
    toTaxi = false,
    enabled = true,
}: {
    memberId: string | undefined
    ownerKey?: string
    addPlayerId?: string | null
    dropPlayerIds?: string[]
    toIr?: boolean
    toTaxi?: boolean
    enabled?: boolean
}) {
    const [answer, setAnswer] = useState<HoldAnswer | null>(null)
    const [undoNotice, setUndoNotice] = useState<string | null>(null)
    const { target: undoingTradeId, free, run: send } = useSending(memberId ? `trades:${memberId}` : null, () => latestCheck.current())
    useStartsOverOnReturn(undoingTradeId !== null)
    const scope = useScope(memberId, ownerKey)
    const facts = useFacts({ member: memberId })
    const dropKey = (dropPlayerIds ?? []).join(',')
    // Changing a choice invalidates the answer during render, before the next effect.
    // Undo belongs to the owner and must still recheck the latest choices when it finishes.
    const reads = useScope(memberId, ownerKey, enabled, addPlayerId, dropKey, toIr, toTaxi)
    const current = answer?.ticket.live() ? answer : null
    const canSubmit = () => current?.ticket.live() === true && current.status !== 'failed' && current.conflicts.length === 0

    const run = useCallback(async () => {
        if (!enabled || !memberId) return
        const ticket = reads.latest()
        setAnswer(null)
        try {
            const next = await checkRosterHold(memberId, {
                addPlayerId: addPlayerId ?? undefined,
                dropPlayerIds: dropKey ? dropKey.split(',') : [],
                toIr,
                toTaxi,
            })
            ticket.commit(() => setAnswer({ ticket, status: 'checked', conflicts: next }))
        } catch (error) {
            // Earlier routers lack this endpoint. Only their explicit route miss falls back to the write check.
            const legacy = getErrorMessage(error) === 'Not found' && (errorStatus(error) === 404 || errorCode(error) === 'not_found')
            ticket.commit(() => setAnswer({ ticket, status: legacy ? 'legacy' : 'failed', conflicts: [] }))
        }
    }, [addPlayerId, dropKey, enabled, memberId, reads, toIr, toTaxi])

    const latestCheck = useRef(run)
    latestCheck.current = run
    useEffect(() => { void run() }, [run])
    useEffect(() => {
        setUndoNotice(null)
    }, [scope])
    useEffect(() => {
        if (!undoNotice) return
        const timer = setTimeout(() => setUndoNotice(null), 5000)
        return () => clearTimeout(timer)
    }, [undoNotice])

    const undoAcceptance = useCallback((conflict: RosterHoldConflict) => {
        if (!memberId) return
        const label = rosterHoldPartnerLabel(conflict.partnerTeamNames)
        const withLabel = label ? ` with ${label}` : ''
        const decision = decide('undo your acceptance', facts.ticket())
        if (!free(decision, conflict.tradeId)) return
        confirmAction('Undo acceptance', `Undo your acceptance of the trade${withLabel}? The offer stays open, other teams keep their answers, and you can accept again.`, () => send(decision, conflict.tradeId, async write => {
            if (!decision.stands()) return
            const ticket = scope.ticket()
            try {
                const { undoTradeAcceptance } = await import('@/lib/trades')
                await write(() => undoTradeAcceptance(conflict.tradeId, memberId, conflict.version))
                ticket.commit(() => {
                    setUndoNotice(`Acceptance undone. Your trade${withLabel} stays open.`)
                })
            } catch (error) {
                decision.fail(error, ticket.live())
            } finally {
                if (ticket.live()) await latestCheck.current()
            }
        }), 'Undo acceptance')
    }, [memberId, scope, facts, free, send])

    return {
        conflicts: current?.conflicts ?? [], checking: enabled && !!memberId && !current,
        failed: current?.status === 'failed', canSubmit, recheck: () => latestCheck.current(),
        undoAcceptance, undoingTradeId, undoNotice,
    }
}
