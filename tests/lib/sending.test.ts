// @vitest-environment happy-dom
// The whole life of one sent action: every way it ends, what it blocks until then, and what a late answer may still do.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { onSendEnd, sendingBlocks, sendingTarget, sendOne, type Sent, type Write } from '@/lib/sending'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { NotSentError, UnconfirmedError } from '@/lib/shared/errors'

const refresh = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/cache/screen-cache', () => ({ refreshScreenVersions: refresh }))

const lock = 'roster:member'
const drop = (target: string, place?: boolean): Sent => ({ target, action: `drop ${target}`, place })
const BUSY = 'Another roster change is still being sent. Try again in a moment.'
const room = (name: string) => sendingBlocks(lock, drop(name, true))
const held = (...names: string[]) => names.map(name => sendingBlocks(lock, drop(name)))
const start = (target: string, send: (write: Write) => Promise<unknown>, stop?: (reason: string) => unknown) => {
    const result = sendOne(lock, drop(target), send, { stop })
    result.catch(() => {})
    return result
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

// Longer than any request with its second try. Only something stuck outside a request reaches it.
const LIMIT = 7 * 60_000
const NOT_SENT = 'The check before it took too long, so nothing was sent. Try again.'
const never = () => new Promise<never>(() => {})

beforeEach(() => { vi.useFakeTimers(); refresh.mockClear(); setSessionOwner('account') })
afterEach(() => { vi.useRealTimers() })

it.each(['nothing newer', 'a newer try'])('ends a check that never comes back, says nothing was sent, and sends nothing when it comes back late after %s', async newer => {
    const check = Promise.withResolvers<void>()
    const late = vi.fn(async () => {})
    const stop = vi.fn()
    let told: unknown
    const first = start('Alex', async write => { await check.promise; await write(late).catch(error => { told = error }) }, stop)
    expect(held('Alex', 'Jordan')).toEqual(['', null])
    await pass(LIMIT - 1)
    expect(held('Alex')).toEqual([''])
    await pass(1)
    await expect(first).resolves.toBe('ended')
    expect(stop).toHaveBeenCalledExactlyOnceWith(NOT_SENT)
    expect(held('Alex', 'Jordan')).toEqual([null, null])

    if (newer === 'a newer try') void start('Alex', write => write(never))
    check.resolve()
    await pass(0)
    expect(late).not.toHaveBeenCalled()
    // Whoever shows errors by itself can tell this one apart, since the person was told already.
    expect(told).toBeInstanceOf(NotSentError)
    expect(sendingTarget(lock)).toBe(newer === 'a newer try' ? 'Alex' : null)
})

it('ends a write that is never answered as unconfirmed, and a late answer leaves the next one alone', async () => {
    const answer = Promise.withResolvers<boolean>()
    const first = start('Alex', write => write(() => answer.promise))
    await pass(LIMIT - 1)
    expect(held('Alex', 'Jordan')).toEqual(['', null])
    await pass(1)
    await expect(first).rejects.toBeInstanceOf(UnconfirmedError)
    expect(refresh).toHaveBeenCalledOnce()
    expect(held('Alex', 'Jordan')).toEqual([null, null])

    const again = Promise.withResolvers<void>()
    void start('Alex', write => write(() => again.promise))
    answer.resolve(true)
    await pass(0)
    expect(held('Alex')).toEqual([''])
})

it.each(['ends', 'never ends'])('holds what was changed, and every change that makes room, until the read after it %s', async how => {
    const shown = Promise.withResolvers<void>()
    const stop = onSendEnd(() => shown.promise)
    const first = start('Alex', write => write(async () => true))
    await pass(60_000)
    // The roster on screen is still the one from before.
    expect([...held('Alex', 'Jordan'), room('Sam')]).toEqual(['', null, BUSY])
    if (how === 'ends') shown.resolve()
    await pass(how === 'ends' ? 0 : LIMIT)
    await expect(first).resolves.toBe('ended')
    expect([...held('Alex'), room('Sam')]).toEqual([null, null])
    expect(vi.getTimerCount()).toBe(0)
    stop()
})

it('holds one action through the reads between its writes, however long they take', async () => {
    const sent: string[] = []
    const first = start('Alex', async write => {
        await write(async () => { sent.push('first') }, { more: true })
        await new Promise(resolve => { setTimeout(resolve, 120_000) })
        await write(async () => { sent.push('second') })
    })
    await pass(119_000)
    expect([...held('Alex'), room('Sam'), sent.join()]).toEqual(['', BUSY, 'first'])
    await pass(1_000)
    await expect(first).resolves.toBe('ended')
    expect([...held('Alex'), sent.join()]).toEqual([null, 'first,second'])
})

it('says that the rest was not sent when the check before it never comes back', async () => {
    const stop = vi.fn()
    void start('Alex', async write => { await write(async () => {}, { more: true }); await never() }, stop)
    await pass(LIMIT)
    expect(stop).toHaveBeenCalledExactlyOnceWith('The check before the last step took too long, so that step was not sent. Check what changed, then try again.')
})

it('sends nothing for an action that has ended', async () => {
    let kept!: Write
    await start('Alex', async write => { kept = write })
    const late = vi.fn(async () => {})
    await expect(kept(late)).rejects.toBeInstanceOf(NotSentError)
    expect(late).not.toHaveBeenCalled()
})

// A change of account is one more way to end, with the same words, nothing left behind and nothing sent after it.
it.each(['checking', 'sending', 'showing'])('ends an action when the account changes while it is %s', async phase => {
    const stop = vi.fn()
    const failed = vi.fn()
    const late = vi.fn(async () => {})
    const check = Promise.withResolvers<void>()
    const off = onSendEnd(never)
    const first = start('Alex', async write => {
        if (phase === 'checking') await check.promise
        else await write(phase === 'sending' ? never : async () => {}).catch(failed)
        await write(late).catch(() => {})
    }, stop)
    await pass(0)
    late.mockClear()
    setSessionOwner(`after ${phase}`)
    check.resolve()
    await pass(0)
    await expect(first).resolves.toBe('ended')
    expect([stop.mock.calls.length, failed.mock.calls.map(([error]) => error instanceof UnconfirmedError)])
        .toEqual(phase === 'checking' ? [1, []] : phase === 'sending' ? [0, [true]] : [0, []])
    expect(late).not.toHaveBeenCalled()
    expect([vi.getTimerCount(), sendingTarget(lock)]).toEqual([0, null])
    off()
})

it('frees a refused change at once', async () => {
    await expect(start('Alex', write => write(async () => { throw new Error('Locked') }))).rejects.toThrow('Locked')
    expect(held('Alex')).toEqual([null])
})

it('makes a change that was chosen to free a place wait for any other, and holds nothing else', async () => {
    void start('Alex', write => write(never))
    expect([room('Jordan'), sendingBlocks(lock, { target: 'Alex+Sam', action: 'swap Alex with Sam' }), ...held('Jordan')])
        .toEqual([BUSY, BUSY, null])
    await pass(LIMIT)
    void sendOne(lock, drop('Sam', true), write => write(never))
    expect([room('Jordan'), ...held('Jordan')]).toEqual([BUSY, null])
})

it.each(['comes', 'never comes'])('waits three more seconds after the device slept for an answer that %s', async how => {
    const answer = Promise.withResolvers<boolean>()
    const first = start('Alex', write => write(() => answer.promise))
    vi.setSystemTime(Date.now() + LIMIT * 2)
    await pass(LIMIT + 2_999)
    expect(held('Alex')).toEqual([''])
    if (how === 'comes') answer.resolve(true)
    await pass(1)
    await (how === 'comes' ? expect(first).resolves.toBe('ended') : expect(first).rejects.toBeInstanceOf(UnconfirmedError))
})
