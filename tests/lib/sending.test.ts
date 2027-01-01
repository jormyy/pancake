// @vitest-environment happy-dom
// The whole life of one sent action: every way it ends, what it blocks until then, and what a late answer may still do.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { onSendEnd, sendingBlocks, sendingTarget, sendOne, type Sent, type Write } from '@/lib/sending'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { UnconfirmedError } from '@/lib/shared/errors'

const refresh = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/cache/screen-cache', () => ({ refreshScreenVersions: refresh }))

const lock = 'roster:member'
const drop = (target: string, place?: boolean): Sent => ({ target, action: `drop ${target}`, place })
const BUSY = 'Another roster change is still being sent. Try again in a moment.'
const held = (...names: string[]) => names.map(name => sendingBlocks(lock, drop(name)))
const start = (target: string, send: (write: Write) => Promise<unknown>, stop?: (reason: string) => unknown) => {
    const result = sendOne(lock, drop(target), send, { stop })
    result.catch(() => {})
    return result
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => { vi.useFakeTimers(); refresh.mockClear(); setSessionOwner('account') })
afterEach(() => { vi.useRealTimers() })

it.each(['nothing newer', 'a newer try'])('ends a check that never comes back, says nothing was sent, and sends nothing when it comes back late after %s', async newer => {
    const check = Promise.withResolvers<void>()
    const late = vi.fn(async () => {})
    const stop = vi.fn()
    const first = start('Alex', async write => { await check.promise; await write(late) }, stop)
    expect(held('Alex', 'Jordan')).toEqual(['', null])
    await pass(59_000)
    expect(held('Alex')).toEqual([''])
    await pass(1_000)
    await expect(first).resolves.toBe('ended')
    expect(stop).toHaveBeenCalledExactlyOnceWith('The check before it took too long, so nothing was sent. Try again.')
    expect(held('Alex', 'Jordan')).toEqual([null, null])

    if (newer === 'a newer try') void start('Alex', write => write(() => new Promise(() => {})))
    check.resolve()
    await pass(0)
    expect(late).not.toHaveBeenCalled()
    expect(sendingTarget(lock)).toBe(newer === 'a newer try' ? 'Alex' : null)
})

it('ends a write that is never answered as unconfirmed, and a late answer leaves the next one alone', async () => {
    const answer = Promise.withResolvers<boolean>()
    const first = start('Alex', write => write(() => answer.promise))
    await pass(89_000)
    expect(held('Alex', 'Jordan')).toEqual(['', null])
    await pass(1_000)
    await expect(first).rejects.toBeInstanceOf(UnconfirmedError)
    expect(refresh).toHaveBeenCalledOnce()
    expect(held('Alex', 'Jordan')).toEqual([null, null])

    const again = Promise.withResolvers<void>()
    void start('Alex', write => write(() => again.promise))
    answer.resolve(true)
    await pass(0)
    expect(held('Alex')).toEqual([''])
})

it('holds only what was changed while the result is read, and never longer than ten seconds', async () => {
    const stop = onSendEnd(() => new Promise(() => {}))
    const first = start('Alex', write => write(async () => true))
    await pass(0)
    // The row still shows what was there before, so only the same row waits for it.
    expect([...held('Alex', 'Jordan'), sendingBlocks(lock, drop('Sam', true))]).toEqual(['', null, null])
    await pass(10_000)
    await expect(first).resolves.toBe('ended')
    expect(held('Alex')).toEqual([null])
    stop()
})

it('frees a refused change at once', async () => {
    await expect(start('Alex', write => write(async () => { throw new Error('Locked') }))).rejects.toThrow('Locked')
    expect(held('Alex')).toEqual([null])
})

it('makes a change that was chosen to free a place wait for any other, and holds nothing else', async () => {
    void start('Alex', write => write(() => new Promise(() => {})))
    expect([sendingBlocks(lock, drop('Jordan', true)), sendingBlocks(lock, { target: 'Alex+Sam', action: 'swap Alex with Sam' }), ...held('Jordan')])
        .toEqual([BUSY, BUSY, null])
    await pass(90_000)
    void sendOne(lock, drop('Sam', true), write => write(() => new Promise(() => {})))
    expect([sendingBlocks(lock, drop('Jordan', true)), ...held('Jordan')]).toEqual([BUSY, null])
})

it('gives an answer that was held back while the device slept a moment to arrive', async () => {
    const answer = Promise.withResolvers<boolean>()
    const first = start('Alex', write => write(() => answer.promise))
    vi.setSystemTime(Date.now() + 600_000)
    await pass(90_000)
    expect(held('Alex')).toEqual([''])
    answer.resolve(true)
    await pass(0)
    await expect(first).resolves.toBe('ended')
})
