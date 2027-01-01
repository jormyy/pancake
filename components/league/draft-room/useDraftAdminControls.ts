import { useEffect, useRef, useState } from 'react'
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
    const pendingDraftsRef = useRef(new Set<string>())
    const openRef = useRef(true)
    const [busyDrafts, setBusyDrafts] = useState(new Set<string>())
    if (activeDraftIdRef.current !== draftId) {
        activeDraftIdRef.current = draftId
        generationRef.current += 1
    }
    useEffect(() => {
        openRef.current = true
        return () => { openRef.current = false }
    }, [])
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
        if (openRef.current && !ownsDraft(capturedDraftId, generation)) { decision.stop('The draft on screen changed before it was sent.'); return }
        if (pendingDraftsRef.current.has(capturedDraftId)) { decision.stop('Another change to the draft is still being sent. Try again in a moment.'); return }
        pendingDraftsRef.current.add(capturedDraftId)
        setBusyDrafts(new Set(pendingDraftsRef.current))
        try {
            await mutate(capturedDraftId)
            if (ownsDraft(capturedDraftId, generation)) await after()
        } catch (error) {
            decision.fail(error)
        } finally {
            pendingDraftsRef.current.delete(capturedDraftId)
            setBusyDrafts(new Set(pendingDraftsRef.current))
        }
    }

    function handleStopDraft() {
        if (!canAct() || !draftId || pendingDraftsRef.current.has(draftId)) return
        const generation = generationRef.current
        const decision = decide('stop draft')
        confirmTarget('stop', draftId, 'Stop draft?', confirmCopy.stop, capturedDraftId => {
            void runAction(capturedDraftId, generation, stopDraft, decision, onStopped)
        }, 'Stop Draft')
    }

    function handleResetDraft() {
        if (!canAct() || !draftId || pendingDraftsRef.current.has(draftId)) return
        const generation = generationRef.current
        const decision = decide('reset draft')
        confirmTarget('reset', draftId, 'Reset draft?', confirmCopy.reset, capturedDraftId => {
            void runAction(capturedDraftId, generation, resetDraft, decision, async () => {
                await refresh()
                if (ownsDraft(capturedDraftId, generation)) onReset?.()
            })
        }, 'Reset Draft')
    }

    function handlePauseDraft() {
        if (!canAct() || !draftId || pendingDraftsRef.current.has(draftId)) return
        void runAction(draftId, generationRef.current, pauseDraft, decide('pause draft'), refresh)
    }

    function handleResumeDraft() {
        if (!canAct() || !draftId || pendingDraftsRef.current.has(draftId)) return
        void runAction(draftId, generationRef.current, resumeDraft, decide('resume draft'), refresh)
    }

    return { handleStopDraft, handleResetDraft, handlePauseDraft, handleResumeDraft, adminBusy: Boolean(draftId && busyDrafts.has(draftId)) }
}
