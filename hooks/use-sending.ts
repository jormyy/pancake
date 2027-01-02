import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useSyncExternalStore } from 'react'
import type { Decision } from '@/lib/decision'
import { onSendEnd, onSendingChange, sendingBlocks, sendingTarget, sendOne, type SendLock, type Visit, type Write } from '@/lib/sending'

type Chosen = Pick<Decision, 'action' | 'stop'>
type Needs = { /** See `Sent`. */ place?: boolean }

export type Sending = {
    /** What is being sent or waits in the queue, from this visit, an earlier one or another screen. Ask `isSending` about one thing in it. */
    readonly target: string | null
    /** False while something in its way is being sent, after saying so. A repeat of that same action needs no words. */
    readonly free: (decision: Chosen, target: string, needs?: Needs) => boolean
    /** Sends unless `free` says no. `send` passes its one real change to `write`, and answers true when that was saved. Says true when it now waits in the queue. */
    readonly run: (decision: Chosen, target: string, send: (write: Write) => Promise<unknown>, needs?: Needs) => Promise<boolean>
}

/**
 * Changes under `lock`, across screens and visits. Two of them wait for each other only when they change the same thing.
 * `onEarlierEnd` runs when one ends that its own screen is no longer there to show, or that was never confirmed.
 */
export function useSending(lock: SendLock | null, onEarlierEnd?: (sent: boolean, target: string) => unknown): Sending {
    const target = useSyncExternalStore(onSendingChange, () => sendingTarget(lock), () => null)
    const visit = useRef<Visit>(undefined)
    const earlierEnded = useEffectEvent((sent: boolean, ended: string) => onEarlierEnd?.(sent, ended))
    useEffect(() => {
        if (!lock) return
        const here = { here: true }
        visit.current = here
        const stop = onSendEnd(ended => ended.lock === lock && !ended.told ? earlierEnded(ended.sent, ended.target) : undefined)
        return () => { here.here = false; stop() }
    }, [lock])
    const free = useCallback((decision: Chosen, next: string, needs?: Needs) => {
        const wait = lock ? sendingBlocks(lock, { ...needs, target: next, action: decision.action }) : null
        if (wait) decision.stop(wait)
        return wait === null
    }, [lock])
    const run = useCallback(async (decision: Chosen, next: string, send: (write: Write) => Promise<unknown>, needs?: Needs) => {
        if (!lock || !free(decision, next, needs)) return false
        return await sendOne(lock, { ...needs, target: next, action: decision.action }, send, { visit: visit.current, stop: decision.stop }) === 'waiting'
    }, [lock, free])
    return useMemo(() => ({ target, free, run }), [target, free, run])
}
