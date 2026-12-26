// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FeedbackProvider, feedbackBridge } from '@/components/ui/feedback'

const motion = vi.hoisted(() => ({ reduced: false }))
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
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
    act(() => { vi.advanceTimersByTime(139) })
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
    act(() => { vi.advanceTimersByTime(0) })
    expect(screen.queryByText('Saved offline')).toBeNull()
})
