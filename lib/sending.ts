import { createRequestId, withRequestId } from '@/lib/api-client'
import { expectRequest, subscribeMutations, waitingChanges } from '@/lib/cache/mutation-queue'
import { refreshScreenVersions } from '@/lib/cache/screen-cache'
import { onSessionCachesCleared, sessionGeneration } from '@/lib/session-cache-registry'
import { startDeadline } from '@/lib/shared/deadline'
import { errorCode, NotSentError, QueuedError, type SendError, STILL_PENDING, UNANSWERED, UnconfirmedError } from '@/lib/shared/errors'

const WAIT = {
    roster: 'Another roster change is still being sent. Try again in a moment.',
    trades: 'Another change to this trade is still being sent. Try again in a moment.',
    claim: 'Another change to this claim is still being sent. Try again in a moment.',
    lineup: 'Another lineup change is still being sent. Try again in a moment.',
    draft: 'Another change to the draft is still being sent. Try again in a moment.',
    league: 'Another league change is still being sent. Try again in a moment.',
    account: 'Your last change is still being sent. Try again in a moment.',
} as const
const NOT_SENT = 'The check before it took too long, so nothing was sent. Try again.'
const REST_NOT_SENT = 'The check before the last step took too long, so that step was not sent. Check what changed, then try again.'

// Each request ends by itself, and this is longer than the slowest one with its second try. It ends only what is stuck somewhere else.
const LIMIT_MS = 7 * 60_000

/** What is changed together, with the team, league, draft or person it belongs to. */
export type SendLock = `${keyof typeof WAIT}:${string}`

/**
 * `target` names what changes, joined by plus signs. `action` is the choice in words, so a repeat of it can be told apart.
 * `place` is set when the change is chosen for the roster as it is now, so any other roster change could make it wrong.
 */
export type Sent = { readonly target: string; readonly action: string; readonly place?: boolean }
/** A screen visit that sends. `here` turns false once the person leaves it. */
export type Visit = { here: boolean }
/**
 * Does one change. Everything before the first and after the last is only reading and showing.
 * Name `requestId` when the change has its own. Say `more` when another change of the same action comes after it:
 * if this one has to wait in the queue, the action stops here instead of going on by itself later.
 */
export type Write = <T>(act: () => PromiseLike<T>, options?: { requestId?: string; more?: boolean }) => Promise<T>
type Held = Sent & { readonly lock: SendLock; readonly key: string; readonly end: () => void; readonly forget: () => void }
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
    for (const record of [...records]) if (!record.key.startsWith(`${sessionGeneration()}:`)) record.end()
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
    if (next.place ? now.length > 0 : now.some(shares)) return WAIT[lock.slice(0, lock.indexOf(':')) as keyof typeof WAIT]
    return waitingChanges(true).some(change => change.lock === lock && (shares(change) || next.place)) ? STILL_PENDING : null
}

/**
 * Runs `send` unless something is in its way. `send` answers true when the change was saved.
 *
 * One record lasts for the whole action: its reads, its writes and the screens' read of the result. What it changes stays held until then.
 * Once it has ended, for any reason, `write` sends nothing more. Ending it early tells the person, through `stop` or as an unconfirmed write.
 * A write that has to wait in the queue is held there instead, and the caller goes on: 'waiting'. `visit` is the screen visit that asked.
 */
export async function sendOne(lock: SendLock, sent: Sent, send: (write: Write) => Promise<unknown>, { visit, stop }: { visit?: Visit; stop?: (reason: string) => unknown } = {}): Promise<'blocked' | 'waiting' | 'ended'> {
    if (sendingBlocks(lock, sent) !== null) return 'blocked'
    const { target, action, place } = sent
    let over = false
    let waiting = false
    let unconfirmed = false
    // What the person confirmed and nobody has sent yet, in the words for when it never is.
    let owed: string | null = NOT_SENT
    let loseAnswer: (() => void) | null = null
    let stopTimer = () => {}
    let goOnAlone = () => {}
    const alone = new Promise<void>(resolve => { goOnAlone = resolve })
    const finish = () => {
        over = true
        stopTimer()
        if (records.delete(record)) publish()
    }
    const end = () => {
        finish()
        if (loseAnswer) { loseAnswer(); return }
        if (owed) stop?.(owed)
        goOnAlone()
    }
    const record: Held = { target, action, place, lock, key: keyOf(lock), end, forget: finish }
    const restart = () => {
        stopTimer()
        if (!over) stopTimer = startDeadline(LIMIT_MS, end, LIMIT_MS)
    }
    const write: Write = async (act, { requestId = createRequestId(), more = false } = {}) => {
        if (over) throw waiting ? new QueuedError() : new NotSentError(owed ?? NOT_SENT)
        let giveUp: (reason: SendError) => void = () => {}
        const given = new Promise<never>((_resolve, reject) => { giveUp = reject })
        const forget = expectRequest(requestId, { lock, target, action, ...(place ? { place } : {}) }, () => {
            waiting = true
            finish()
            if (more) giveUp(new QueuedError())
            goOnAlone()
        })
        loseAnswer = () => giveUp(new UnconfirmedError())
        owed = more ? REST_NOT_SENT : null
        restart()
        try {
            const result = await Promise.race([withRequestId(requestId, act), given])
            unconfirmed = false
            return result
        } catch (error) {
            if (!(error instanceof UnconfirmedError) && errorCode(error) !== UNANSWERED) throw error
            unconfirmed = true
            void refreshScreenVersions().catch(() => undefined)
            throw error instanceof UnconfirmedError ? error : new UnconfirmedError()
        } finally {
            forget()
            loseAnswer = null
            restart()
        }
    }
    records.add(record)
    restart()
    publish()
    const run = async () => {
        let saved = false
        try {
            saved = await send(write) === true
        } finally {
            owed = null
            // Another account's screens have nothing to read for this one.
            if (record.key === keyOf(lock)) {
                const shown = Promise.allSettled([...endListeners].map(async listener => listener({ ...sent, lock, sent: saved, told: !unconfirmed && (visit?.here ?? false) })))
                if (!over) await Promise.race([shown, alone])
            }
            finish()
        }
    }
    // What waits in the queue, or never comes back, goes on without whoever waits here.
    await Promise.race([run(), alone])
    return waiting ? 'waiting' : 'ended'
}

/** For tests, which share one page. */
export function forgetSending(): void {
    for (const record of [...records]) record.forget()
}
