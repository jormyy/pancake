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
const drop = (screen: ReturnType<typeof open>, name: string, write: () => Promise<unknown>) =>
    act(async () => { void screen.result.current.run(decide(`drop ${name}`), name, write) })

it('keeps one change going across visits: a repeat is quiet, another one has to wait', async () => {
    const saved = Promise.withResolvers<true>()
    const repeat = vi.fn()
    const first = open()
    await drop(first, 'Alex', () => saved.promise)
    first.unmount()
    const back = open()
    expect(back.result.current.target).toBe('Alex')
    await drop(back, 'Alex', repeat)
    expect(alert).not.toHaveBeenCalled()
    await drop(back, 'Jordan', repeat)
    expect(alert).toHaveBeenCalledExactlyOnceWith('Could not drop Jordan', 'Another roster change is still being sent. Try again in a moment.')
    expect(repeat).not.toHaveBeenCalled()

    // The screen that came back has to read the result before it can offer the next change.
    const read = Promise.withResolvers<void>()
    back.onEarlierEnd.mockReturnValue(read.promise)
    await act(async () => saved.resolve(true))
    expect(back.onEarlierEnd).toHaveBeenCalledExactlyOnceWith(true, 'Alex')
    expect(back.result.current.target).toBe('Alex')
    await act(async () => read.resolve())
    expect(back.result.current.target).toBeNull()
    await drop(back, 'Jordan', repeat)
    expect(repeat).toHaveBeenCalledOnce()
    expect(back.onEarlierEnd).toHaveBeenCalledOnce()
})

it('starts clean for the next account, which hears nothing of the last one', async () => {
    const saved = Promise.withResolvers<true>()
    const next = Promise.withResolvers<true>()
    const first = open()
    await drop(first, 'Alex', () => saved.promise)
    first.unmount()
    setSessionOwner('someone else')
    const other = open()
    expect(other.result.current.target).toBeNull()
    await drop(other, 'Jordan', () => next.promise)
    await act(async () => saved.resolve(true))
    expect(other.onEarlierEnd).not.toHaveBeenCalled()
    expect(other.result.current.target).toBe('Jordan')
    await act(async () => next.resolve(true))
    expect(other.result.current.target).toBeNull()
})

it('holds a list to its own rows, and leaves the other rows free', async () => {
    const saved = Promise.withResolvers<true>()
    const list = open('claim:member')
    const form = open('claim:member:alex')
    const other = open('claim:member:jordan')
    await act(async () => { void list.result.current.run(decide('cancel the claim'), 'one', () => saved.promise, 'alex') })
    expect([list, form, other].map(screen => screen.result.current.target)).toEqual(['one', 'one', null])
    await act(async () => saved.resolve(true))
    expect(list.result.current.target).toBeNull()
})
