// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ModalLayer } from '@/components/ui/ModalLayer'

beforeEach(() => vi.useFakeTimers())
afterEach(() => { cleanup(); vi.useRealTimers() })

const layer = () => screen.queryByRole('dialog')

it('slides a modal in, keeps it through the slide out, then unmounts it', () => {
    const view = render(<ModalLayer visible animationType="slide"><p>Review</p></ModalLayer>)
    expect(layer()?.className).toContain('slideIn')
    view.rerender(<ModalLayer visible={false} animationType="slide"><p>Review</p></ModalLayer>)
    expect(layer()?.className).toContain('slideOut')
    act(() => { vi.advanceTimersByTime(249) })
    expect(layer()).not.toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(layer()).toBeNull()
})

it('reopens a modal that is sliding out', () => {
    const view = render(<ModalLayer visible animationType="slide"><p>Review</p></ModalLayer>)
    view.rerender(<ModalLayer visible={false} animationType="slide"><p>Review</p></ModalLayer>)
    view.rerender(<ModalLayer visible animationType="slide"><p>Review</p></ModalLayer>)
    expect(layer()?.className).toContain('slideIn')
    act(() => { vi.advanceTimersByTime(300) })
    expect(layer()).not.toBeNull()
})

it('unmounts a modal without a slide at once', () => {
    const view = render(<ModalLayer visible><p>Sheet</p></ModalLayer>)
    expect(layer()?.className).not.toContain('slide')
    view.rerender(<ModalLayer visible={false}><p>Sheet</p></ModalLayer>)
    expect(layer()).toBeNull()
})
