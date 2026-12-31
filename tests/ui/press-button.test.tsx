// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { PressButton } from '@/components/Motion'

afterEach(() => { cleanup(); vi.useRealTimers() })

it('presses, keeps its place, and lets the caller style it except for opacity', () => {
    const onClick = vi.fn()
    render(<PressButton onClick={onClick} role="button" aria-label="Add" style={{ paddingInline: 8, opacity: 0.2 }}>Add</PressButton>)
    const control = screen.getByRole('button', { name: 'Add' })
    fireEvent.click(control)
    expect(onClick).toHaveBeenCalledOnce()
    expect(control.style.paddingInline).toBe('8px')
    expect(control.style.opacity).toBe('1')
    expect(control.style.transform).toBe('')
})

it('dims and ignores presses while disabled', () => {
    const onClick = vi.fn()
    render(<PressButton onClick={onClick} disabled disabledOpacity={0.4} aria-label="Drop">Drop</PressButton>)
    const control = screen.getByRole('button', { name: 'Drop' })
    fireEvent.click(control)
    expect(onClick).not.toHaveBeenCalled()
    expect(control.style.opacity).toBe('0.4')
    expect(control.getAttribute('aria-disabled')).toBe('true')
})

it('ignores a long press on a disabled row', () => {
    vi.useFakeTimers()
    const onLongPress = vi.fn()
    render(<PressButton disabled onLongPress={onLongPress}>Player</PressButton>)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Player' }))
    act(() => { vi.advanceTimersByTime(550) })
    expect(onLongPress).not.toHaveBeenCalled()
})

it.each(['disabled', 'aria-disabled', 'aria-busy'] as const)(
    'cancels a pending hold when the row becomes %s',
    state => {
        vi.useFakeTimers()
        const onLongPress = vi.fn()
        const { rerender } = render(<PressButton onLongPress={onLongPress}>Player</PressButton>)
        const row = screen.getByRole('button', { name: 'Player' })
        fireEvent.pointerDown(row)
        act(() => { vi.advanceTimersByTime(200) })
        rerender(<PressButton {...{ [state]: true }} onLongPress={onLongPress}>Player</PressButton>)
        act(() => { vi.advanceTimersByTime(350) })
        expect(onLongPress).not.toHaveBeenCalled()
        fireEvent.pointerUp(row)

        rerender(<PressButton onLongPress={onLongPress}>Player</PressButton>)
        fireEvent.pointerDown(row)
        act(() => { vi.advanceTimersByTime(500) })
        expect(onLongPress).toHaveBeenCalledOnce()
    },
)

it('fires a long press after the hold and swallows the click that ends it', () => {
    vi.useFakeTimers()
    const onClick = vi.fn(), onLongPress = vi.fn()
    render(<PressButton onClick={onClick} onLongPress={onLongPress} delayLongPress={400} aria-label="Open player">Row</PressButton>)
    const control = screen.getByRole('button', { name: 'Open player' })
    fireEvent.pointerDown(control)
    act(() => { vi.advanceTimersByTime(399) })
    expect(onLongPress).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
    expect(onLongPress).toHaveBeenCalledOnce()
    fireEvent.pointerUp(control)
    fireEvent.click(control)
    expect(onClick).not.toHaveBeenCalled()
    fireEvent.pointerDown(control)
    act(() => { vi.advanceTimersByTime(100) })
    fireEvent.pointerUp(control)
    fireEvent.click(control)
    expect(onClick).toHaveBeenCalledOnce()
    expect(onLongPress).toHaveBeenCalledOnce()
})

it('maps the role and accessibility state onto the button', () => {
    render(<PressButton role="checkbox" aria-checked aria-label="Pick" aria-selected={true} aria-description="Adds the pick">Pick</PressButton>)
    const control = screen.getByRole('checkbox', { name: 'Pick' })
    expect(control.getAttribute('aria-checked')).toBe('true')
    expect(control.getAttribute('aria-selected')).toBe('true')
    expect(control.getAttribute('aria-description')).toBe('Adds the pick')
})
