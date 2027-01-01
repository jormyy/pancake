import { useEffect, useRef } from 'react'
import { useSending } from '@/hooks/use-sending'
import { pauseDraft, resetDraft, resumeDraft, stopDraft } from '@/lib/draft'
import { decide, OFFLINE, type Decision } from '@/lib/decision'
import { confirmTarget } from '@/lib/confirmed-action'
import { isOnline } from '@/lib/lifecycle'

type DraftAdminConfirmCopy = {
    stop: string
    reset: string
    pause: string
    resume: string
}

export function useDraftAdminControls({
    draftId,
    confirmCopy,
    refresh,
    onStopped,
    onReset,
    canAct = () => true,
    isCurrentVisit = canAct,
}: {
    draftId?: string
    confirmCopy: DraftAdminConfirmCopy
    refresh: () => Promise<void>
    onStopped: () => void
    onReset?: () => void
    canAct?: () => boolean
    isCurrentVisit?: () => boolean
}) {
    const activeDraftIdRef = useRef(draftId)
    const generationRef = useRef(0)
    const { target: changing, free, run: send } = useSending(draftId ? `draft:${draftId}:admin` : null, refresh)
    if (activeDraftIdRef.current !== draftId) {
        activeDraftIdRef.current = draftId
        generationRef.current += 1
    }
    useEffect(() => {
        activeDraftIdRef.current = draftId
        return () => {
            if (activeDraftIdRef.current === draftId) {
                activeDraftIdRef.current = undefined
                generationRef.current += 1
            }
        }
    }, [draftId])
    // canAct gates only the first press. A live update can clear it before the confirmation or the reply arrives.
    const ownsDraft = (capturedDraftId: string, generation: number) =>
        isCurrentVisit() && activeDraftIdRef.current === capturedDraftId && generationRef.current === generation

    async function runAction<Id extends string>(
        capturedDraftId: Id,
        generation: number,
        mutate: (id: Id) => Promise<unknown>,
        decision: Decision,
        after: () => void | Promise<void>,
    ) {
        if (!decision.stands()) return
        if (!isOnline()) { decision.stop(OFFLINE); return }
        await send(decision, capturedDraftId, async write => {
            try {
                await write(() => mutate(capturedDraftId))
                if (ownsDraft(capturedDraftId, generation)) await after()
            } catch (error) {
                decision.fail(error)
            }
        })
    }

    function handleStopDraft() {
        if (!canAct() || !draftId) return
        const generation = generationRef.current
        const decision = decide('stop draft')
        if (!free(decision, draftId)) return
        confirmTarget('stop', draftId, 'Stop draft?', confirmCopy.stop, capturedDraftId => {
            void runAction(capturedDraftId, generation, stopDraft, decision, onStopped)
        }, 'Stop Draft')
    }

    function handleResetDraft() {
        if (!canAct() || !draftId) return
        const generation = generationRef.current
        const decision = decide('reset draft')
        if (!free(decision, draftId)) return
        confirmTarget('reset', draftId, 'Reset draft?', confirmCopy.reset, capturedDraftId => {
            void runAction(capturedDraftId, generation, resetDraft, decision, async () => {
                await refresh()
                if (ownsDraft(capturedDraftId, generation)) onReset?.()
            })
        }, 'Reset Draft')
    }

    function handlePauseDraft() {
        if (!canAct() || !draftId) return
        void runAction(draftId, generationRef.current, pauseDraft, decide('pause draft'), refresh)
    }

    function handleResumeDraft() {
        if (!canAct() || !draftId) return
        void runAction(draftId, generationRef.current, resumeDraft, decide('resume draft'), refresh)
    }

    return { handleStopDraft, handleResetDraft, handlePauseDraft, handleResumeDraft, adminBusy: changing !== null }
}
