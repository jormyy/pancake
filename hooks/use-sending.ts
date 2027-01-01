import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useSyncExternalStore } from 'react'
import type { Decision } from '@/lib/decision'
import { isPartOf, onSendEnd, onSendingChange, sendingBlocks, sendingTarget, sendOne, type SendLock, type Visit } from '@/lib/sending'

type Chosen = Pick<Decision, 'action' | 'stop'>
const lockOf = (lock: SendLock, part?: string): SendLock => part ? `${lock}:${part}` : lock

export type Sending = {
    /** What is being sent, by this visit, an earlier one or another screen. */
    readonly target: string | null
    /** False while something is being sent, after saying so. A repeat of that same action needs no words. */
    readonly free: (decision: Chosen, target: string, part?: string) => boolean
    /** Sends unless `free` says no. `send` answers true when the change was saved. */
    readonly run: (decision: Chosen, target: string, send: () => Promise<unknown>, part?: string) => Promise<void>
}

/**
 * One change at a time under `lock`, across screens and visits. A list holds its rows' locks as parts of its own.
 * `onEarlierEnd` runs when something ends that its own screen is no longer there to show. The lock stays held until it settles.
 */
export function useSending(lock: SendLock | null, onEarlierEnd?: (sent: boolean, target: string) => unknown): Sending {
    const target = useSyncExternalStore(onSendingChange, () => sendingTarget(lock), () => null)
    const visit = useRef<Visit>(undefined)
    const earlierEnded = useEffectEvent((sent: boolean, ended: string) => onEarlierEnd?.(sent, ended))
    useEffect(() => {
        if (!lock) return
        const here = { here: true }
        visit.current = here
        const stop = onSendEnd(ended => isPartOf(ended.lock, lock) && !ended.told ? earlierEnded(ended.sent, ended.target) : undefined)
        return () => { here.here = false; stop() }
    }, [lock])
    const free = useCallback((decision: Chosen, next: string, part?: string) => {
        const wait = lock ? sendingBlocks(lockOf(lock, part), { target: next, action: decision.action }) : null
        if (wait) decision.stop(wait)
        return wait === null
    }, [lock])
    const run = useCallback(async (decision: Chosen, next: string, send: () => Promise<unknown>, part?: string) => {
        if (lock && free(decision, next, part)) await sendOne(lockOf(lock, part), { target: next, action: decision.action }, send, visit.current)
    }, [lock, free])
    return useMemo(() => ({ target, free, run }), [target, free, run])
}
