import { createRequestId, withRequestId } from '@/lib/api-client'
import { expectRequest, subscribeMutations, waitingChanges } from '@/lib/cache/mutation-queue'
import { refreshScreenVersions } from '@/lib/cache/screen-cache'
import { onSessionCachesCleared, sessionGeneration } from '@/lib/session-cache-registry'
import { startDeadline } from '@/lib/shared/deadline'
import { errorCode, UNANSWERED, UnconfirmedError } from '@/lib/shared/errors'

const WAIT = {
    roster: 'Another roster change is still being sent. Try again in a moment.',
    trades: 'Another change to this trade is still being sent. Try again in a moment.',
    claim: 'Another change to this claim is still being sent. Try again in a moment.',
    lineup: 'Another lineup change is still being sent. Try again in a moment.',
    draft: 'Another change to the draft is still being sent. Try again in a moment.',
    league: 'Another league change is still being sent. Try again in a moment.',
    account: 'Your last change is still being sent. Try again in a moment.',
} as const
const QUEUED = 'An earlier change is still pending. Try again once it is sent.'
const NOT_SENT = 'The check before it took too long, so nothing was sent. Try again.'

// Every request ends sooner by itself. These end what is stuck somewhere else.
const LIMIT_MS = { reading: 60_000, writing: 90_000, settling: 10_000 }

/** What is changed together, with the team, league, draft or person it belongs to. */
export type SendLock = `${keyof typeof WAIT}:${string}`

/**
 * `target` names what changes, joined by plus signs. `action` is the choice in words, so a repeat of it can be told apart.
 * `place` is set when the change is chosen for the roster as it is now, so any other roster change could make it wrong.
 */
export type Sent = { readonly target: string; readonly action: string; readonly place?: boolean }
/** A screen visit that sends. `here` turns false once the person leaves it. */
export type Visit = { here: boolean }
/** Does the write itself. Everything before it is only reading, and everything after it only shows the result. Name `requestId` when the write has its own. */
export type Write = <T>(act: () => PromiseLike<T>, requestId?: string) => Promise<T>
type Held = Sent & { readonly lock: SendLock; readonly key: string; phase: keyof typeof LIMIT_MS }
type Ended = Sent & { readonly lock: SendLock; readonly sent: boolean; readonly told: boolean }
type EndListener = (ended: Ended) => unknown

// Kept outside every screen. Leaving one does not end what it is sending, so coming back must not send it again.
const records = new Set<Held>()
const readers = new Set<() => void>()
const endListeners = new Set<EndListener>()

// The next account, or the same person signed in again, starts with nothing being sent.
const keyOf = (lock: SendLock) => `${sessionGeneration()}:${lock}`
const publish = () => { for (const notify of [...readers]) notify() }
onSessionCachesCleared(() => {
    for (const record of records) if (!record.key.startsWith(`${sessionGeneration()}:`)) records.delete(record)
    publish()
})

export function onSendingChange(notify: () => void): () => void {
    readers.add(notify)
    const stop = subscribeMutations(notify)
    return () => { readers.delete(notify); stop() }
}

export function onSendEnd(listener: EndListener): () => void {
    endListeners.add(listener)
    return () => { endListeners.delete(listener) }
}

const heldUnder = (lock: SendLock) => [...records].filter(({ key }) => key === keyOf(lock))

/** What is being sent under `lock`, or waits in the queue. */
export function sendingTarget(lock: SendLock | null): string | null {
    if (!lock) return null
    return [...heldUnder(lock), ...waitingChanges().filter(change => change.lock === lock)].map(({ target }) => target).join('+') || null
}

/** True when `id` is one of the things `target` names. */
export function isSending(target: string | null, id: string): boolean {
    return target?.split('+').includes(id) ?? false
}

/** Why `next` has to wait: '' when it is itself what is being sent, and null when nothing is in its way. */
export function sendingBlocks(lock: SendLock, next: Sent): string | null {
    const shares = ({ target }: { target: string }) => next.target.split('+').some(id => isSending(target, id))
    const now = heldUnder(lock)
    if (now.some(({ target, action }) => target === next.target && action === next.action)) return ''
    if (now.some(record => shares(record) || next.place && record.phase !== 'settling')) return WAIT[lock.slice(0, lock.indexOf(':')) as keyof typeof WAIT]
    return waitingChanges(true).some(change => change.lock === lock && (shares(change) || next.place)) ? QUEUED : null
}

/**
 * Runs `send` unless something is in its way. `send` answers true when the change was saved.
 *
 * What it changes stays held while it reads and writes, and then until the screen has read the result, each for a limited time.
 * A write that has to wait in the queue is held there instead, and the caller goes on: 'waiting'. `stop` says why nothing was sent. `visit` is the screen visit that asked.
 */
export async function sendOne(lock: SendLock, sent: Sent, send: (write: Write) => Promise<unknown>, { visit, stop }: { visit?: Visit; stop?: (reason: string) => unknown } = {}): Promise<'blocked' | 'waiting' | 'ended'> {
    if (sendingBlocks(lock, sent) !== null) return 'blocked'
    const { target, action, place } = sent
    const record: Held = { target, action, place, lock, key: keyOf(lock), phase: 'reading' }
    let over = false
    let unconfirmed = false
    let waiting = false
    let stopTimer = () => {}
    let goOnAlone = () => {}
    const alone = new Promise<void>(resolve => { goOnAlone = resolve })
    const leave = () => {
        stopTimer()
        if (records.delete(record)) publish()
    }
    const letGo = () => { leave(); goOnAlone() }
    const enter = (phase: Held['phase'], onEnd: () => void) => {
        stopTimer()
        record.phase = phase
        records.add(record)
        stopTimer = startDeadline(LIMIT_MS[phase], onEnd)
        publish()
    }
    const write: Write = async (act, requestId = createRequestId()) => {
        if (over) throw new Error(NOT_SENT)
        // An earlier part may have waited in the queue, and something else may have started since.
        const wait = records.has(record) ? null : sendingBlocks(lock, sent)
        if (wait !== null) throw new Error(wait || QUEUED)
        const forget = expectRequest(requestId, { lock, target, action, ...(place ? { place } : {}) }, () => { waiting = true; letGo() })
        const late = new Promise<never>((_resolve, reject) => { enter('writing', () => reject(new UnconfirmedError())) })
        let saved = false
        try {
            const result = await Promise.race([withRequestId(requestId, act), late])
            saved = true
            unconfirmed = false
            return result
        } catch (error) {
            if (!(error instanceof UnconfirmedError) && errorCode(error) !== UNANSWERED) throw error
            unconfirmed = true
            void refreshScreenVersions().catch(() => undefined)
            throw error instanceof UnconfirmedError ? error : new UnconfirmedError()
        } finally {
            forget()
            if (records.has(record)) {
                if (saved || unconfirmed) enter('settling', letGo)
                else leave()
            }
        }
    }
    enter('reading', () => { over = true; stop?.(NOT_SENT); letGo() })
    const run = async () => {
        let saved = false
        try {
            saved = await send(write) === true
        } finally {
            // Another account's screens have nothing to read for this one.
            if (record.key === keyOf(lock)) {
                await Promise.allSettled([...endListeners].map(async listener => listener({ ...sent, lock, sent: saved, told: !unconfirmed && (visit?.here ?? false) })))
            }
            leave()
        }
    }
    // What waits in the queue, or never comes back, goes on without whoever waits here.
    await Promise.race([run(), alone])
    return waiting ? 'waiting' : 'ended'
}

/** For tests, which share one page. */
export function forgetSending(): void {
    records.clear()
}
