// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FeedbackProvider, feedbackBridge } from '@/components/ui/feedback'

const motion = vi.hoisted(() => ({ reduced: false }))
vi.mock('@/components/Motion', () => ({ useReducedMotion: () => motion.reduced }))

beforeEach(() => { vi.useFakeTimers(); motion.reduced = false })
afterEach(() => { cleanup(); vi.useRealTimers() })

it('fades a toast in, then fades it out on dismiss before removing it', () => {
    render(<FeedbackProvider>{null}</FeedbackProvider>)
    act(() => feedbackBridge.api!.success('Lineup saved'))
    const toast = screen.getByText('Lineup saved').closest('div')!.parentElement!
    expect(toast.className).toContain('toastEntering')
    fireEvent.click(screen.getByLabelText('Dismiss'))
    expect(toast.className).toContain('toastLeaving')
    // Unseen after the fade, it still takes a late press for a moment.
    act(() => { vi.advanceTimersByTime(539) })
    expect(screen.queryByText('Lineup saved')).not.toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.queryByText('Lineup saved')).toBeNull()
})

it('removes a toast at once with reduced motion, after its display time', () => {
    motion.reduced = true
    render(<FeedbackProvider>{null}</FeedbackProvider>)
    act(() => feedbackBridge.api!.info('Saved offline'))
    expect(screen.getByText('Saved offline').closest('div')!.parentElement!.className).not.toContain('toastEntering')
    act(() => { vi.advanceTimersByTime(4200) })
    act(() => { vi.advanceTimersByTime(400) })
    expect(screen.queryByText('Saved offline')).toBeNull()
})

const raise = (...calls: ['error' | 'info' | 'success', string][]) =>
    act(() => { for (const [variant, text] of calls) feedbackBridge.api![variant](text) })
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const onScreen = () => screen.queryAllByRole('button', { name: 'Dismiss' }).map(button => button.parentElement!.textContent)

it('shows one message, a newer error at once, and announces errors as alerts', () => {
    render(<FeedbackProvider>{null}</FeedbackProvider>)
    raise(['info', 'Locked'])
    expect(screen.getByRole('status').textContent).toContain('Locked')
    raise(['error', 'First'], ['error', 'Second'])
    expect(onScreen()).toHaveLength(1)
    expect(screen.getByRole('alert').textContent).toContain('Second')
    pass(6000)
    pass(540)
    expect(onScreen()).toEqual([])
})

it('restarts the time of a repeated error', () => {
    render(<FeedbackProvider>{null}</FeedbackProvider>)
    raise(['error', 'Not saved'])
    pass(5000)
    raise(['error', 'Not saved'])
    pass(5999)
    expect(screen.queryByText('Not saved')).not.toBeNull()
})

it.each([
    ['success', '/', 'Saved'],
    ['info', '/', undefined],
    ['info', '/claim-player', 'Saved'],
] as const)('holds a %s notice behind an unread error and shows it next on %s only where it belongs', (variant, path, expected) => {
    window.history.replaceState(null, '', '/claim-player')
    render(<FeedbackProvider>{null}</FeedbackProvider>)
    raise(['error', 'Not saved'], [variant, 'Saved'])
    expect(onScreen()).toEqual([expect.stringContaining('Not saved')])
    window.history.replaceState(null, '', path)
    pass(6000)
    pass(140)
    expect(screen.queryByText('Not saved')).toBeNull()
    expect(screen.queryByText('Saved') === null).toBe(expected === undefined)
    window.history.replaceState(null, '', '/')
})

it('ignores a pointer press on Dismiss until the message can be read', () => {
    render(<FeedbackProvider>{null}</FeedbackProvider>)
    raise(['error', 'Not saved'])
    fireEvent.click(screen.getByLabelText('Dismiss'), { detail: 1 })
    pass(540)
    expect(screen.queryByText('Not saved')).not.toBeNull()
    pass(1000)
    fireEvent.click(screen.getByLabelText('Dismiss'), { detail: 1 })
    pass(540)
    expect(screen.queryByText('Not saved')).toBeNull()
})

it('forgets the shown and waiting messages when told the league was left', () => {
    render(<FeedbackProvider>{null}</FeedbackProvider>)
    raise(['error', 'Not saved'], ['success', 'Saved'])
    act(() => feedbackBridge.api!.clear())
    pass(10000)
    expect(onScreen()).toEqual([])
})

it('keeps a message that comes while the app is in the background until the person has had time to read it', () => {
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    render(<FeedbackProvider>{null}</FeedbackProvider>)
    raise(['error', 'Could not drop the player'])
    pass(60_000)
    state.mockReturnValue('visible')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    pass(5999)
    expect(screen.getByRole('alert').textContent).toContain('Could not drop the player')
    pass(1)
    pass(540)
    expect(onScreen()).toEqual([])
    state.mockRestore()
})
