import { sessionGeneration } from '@/lib/session-cache-registry'

const WAIT = {
    roster: 'Another roster change is still being sent. Try again in a moment.',
    trades: 'Another trade action is still being sent. Try again in a moment.',
    claim: 'Another change to this claim is still being sent. Try again in a moment.',
    lineup: 'Another lineup change is still being sent. Try again in a moment.',
    draft: 'Another change to the draft is still being sent. Try again in a moment.',
    league: 'Another league change is still being sent. Try again in a moment.',
    account: 'Your last change is still being sent. Try again in a moment.',
} as const

/** What takes one change at a time, with the team, league, draft or person it belongs to. */
export type SendLock = `${keyof typeof WAIT}:${string}`

/** `target` names what changes, joined by plus signs. `action` is the choice in words, so a repeat of it can be told apart. */
export type Sent = { readonly target: string; readonly action: string }
/** A screen visit that sends. `here` turns false once the person leaves it. */
export type Visit = { here: boolean }
type Ended = Sent & { readonly lock: SendLock; readonly sent: boolean; readonly told: boolean }
type EndListener = (ended: Ended) => unknown

// Kept outside every screen. Leaving one does not end what it is sending, so coming back must not send it again.
const sending = new Map<string, Sent>()
const readers = new Set<() => void>()
const endListeners = new Set<EndListener>()

// The next account, or the same person signed in again, starts with nothing being sent.
const keyOf = (lock: SendLock) => `${sessionGeneration()}:${lock}`
const publish = () => { for (const notify of [...readers]) notify() }

export function onSendingChange(notify: () => void): () => void {
    readers.add(notify)
    return () => { readers.delete(notify) }
}

/** The lock stays held until every answer from `listener` has settled, so a screen can read the result first. */
export function onSendEnd(listener: EndListener): () => void {
    endListeners.add(listener)
    return () => { endListeners.delete(listener) }
}

/** True when `lock` is `whole`, or one of its parts. */
export const isPartOf = (lock: string, whole: string) => lock === whole || lock.startsWith(`${whole}:`)

/** What is being sent under `lock` and its parts. */
export function sendingTarget(lock: SendLock | null): string | null {
    if (!lock) return null
    return [...sending].flatMap(([key, { target }]) => isPartOf(key, keyOf(lock)) ? [target] : []).join('+') || null
}

/** True when `id` is one of the things `target` names. */
export function isSending(target: string | null, id: string): boolean {
    return target?.split('+').includes(id) ?? false
}

/** Why `action` has to wait: '' when it is itself what is being sent, and null when nothing is. */
export function sendingBlocks(lock: SendLock, { target, action }: Sent): string | null {
    const held = sending.get(keyOf(lock))
    if (!held) return null
    return held.target === target && held.action === action ? '' : WAIT[lock.slice(0, lock.indexOf(':')) as keyof typeof WAIT]
}

/**
 * Runs `send` unless the lock is held, and says whether it ran. The lock covers the reads before the write too.
 * `send` answers true when the change was saved. `visit` is the one that asked, when a screen did.
 */
export async function sendOne(lock: SendLock, { target, action }: Sent, send: () => Promise<unknown>, visit?: Visit): Promise<boolean> {
    const key = keyOf(lock)
    if (sending.has(key)) return false
    const mine = { target, action }
    sending.set(key, mine)
    publish()
    let sent = false
    try {
        sent = await send() === true
    } finally {
        // Another account's screens have nothing to read for this one.
        if (key === keyOf(lock)) await Promise.allSettled([...endListeners].map(async listener => listener({ lock, target, action, sent, told: visit?.here ?? false })))
        if (sending.get(key) === mine) sending.delete(key)
        publish()
    }
    return true
}

/** For tests, which share one page. */
export function forgetSending(): void {
    sending.clear()
}
