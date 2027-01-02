// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { useSending } from '@/hooks/use-sending'
import { decide } from '@/lib/decision'
import type { SendLock } from '@/lib/sending'
import { setSessionOwner } from '@/lib/session-cache-registry'

const alert = vi.hoisted(() => vi.fn())
vi.mock('@/lib/alert', () => ({ showAlert: alert, showSuccess: vi.fn() }))
beforeEach(() => { alert.mockClear(); setSessionOwner('account') })

const open = (lock: SendLock = 'roster:member', onEarlierEnd = vi.fn()) => ({ ...renderHook(() => useSending(lock, onEarlierEnd)), onEarlierEnd })
const drop = (screen: ReturnType<typeof open>, name: string, act_: () => Promise<unknown>, target = name) =>
    act(async () => {
        const decision = decide(`drop ${name}`)
        void screen.result.current.run(decision, target, write => write(act_).catch(error => { decision.fail(error) }))
    })

it('keeps one change going across visits: a repeat is quiet, the same player waits, and another one is free', async () => {
    const saved = Promise.withResolvers<true>()
    const repeat = vi.fn(async () => true)
    const first = open()
    await drop(first, 'Alex', () => saved.promise)
    first.unmount()
    const back = open()
    expect(back.result.current.target).toBe('Alex')
    await drop(back, 'Alex', repeat)
    expect(alert).not.toHaveBeenCalled()
    await drop(back, 'Jordan', repeat, 'Jordan+Alex')
    expect(alert).toHaveBeenCalledExactlyOnceWith('Could not drop Jordan', 'Another roster change is still being sent. Try again in a moment.')
    expect(repeat).not.toHaveBeenCalled()
    await drop(back, 'Sam', repeat)
    expect(repeat).toHaveBeenCalledOnce()

    // The screen that came back has to read the result before it can offer the same player again.
    const read = Promise.withResolvers<void>()
    back.onEarlierEnd.mockReturnValue(read.promise)
    await act(async () => saved.resolve(true))
    expect(back.onEarlierEnd).toHaveBeenCalledExactlyOnceWith(true, 'Alex')
    expect(back.result.current.target).toBe('Alex')
    await act(async () => read.resolve())
    expect(back.result.current.target).toBeNull()
})

it('starts clean for the next account, which hears nothing of the last one', async () => {
    const saved = Promise.withResolvers<true>()
    const next = Promise.withResolvers<true>()
    const first = open()
    await drop(first, 'Alex', () => saved.promise)
    // A screen that stays mounted has to show it at once, without another change to wake it.
    await act(async () => setSessionOwner('someone else'))
    expect(first.result.current.target).toBeNull()
    expect(alert).toHaveBeenCalledExactlyOnceWith('Check your last change', 'Your account changed before we could confirm it.')
    first.unmount()
    const other = open()
    await drop(other, 'Jordan', () => next.promise)
    await act(async () => saved.resolve(true))
    expect(other.onEarlierEnd).not.toHaveBeenCalled()
    expect(other.result.current.target).toBe('Jordan')
    await act(async () => next.resolve(true))
    expect(other.result.current.target).toBeNull()
})
