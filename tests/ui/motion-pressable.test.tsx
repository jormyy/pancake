// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { MotionPressable } from '@/components/Motion'

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, StyleSheet: { create: (styles: unknown) => styles } }))
afterEach(() => { cleanup(); vi.useRealTimers() })

it('presses, keeps its place, and lets the caller style it except for opacity', () => {
    const onPress = vi.fn()
    render(<MotionPressable onPress={onPress} accessibilityRole="button" accessibilityLabel="Add" style={[{ paddingHorizontal: 8, opacity: 0.2 }]}>Add</MotionPressable>)
    const control = screen.getByRole('button', { name: 'Add' })
    fireEvent.click(control)
    expect(onPress).toHaveBeenCalledOnce()
    expect(control.style.paddingLeft).toBe('8px')
    expect(control.style.opacity).toBe('1')
    expect(control.style.transform).toBe('')
})

it('dims and ignores presses while disabled', () => {
    const onPress = vi.fn()
    render(<MotionPressable onPress={onPress} disabled disabledOpacity={0.4} accessibilityLabel="Drop">Drop</MotionPressable>)
    const control = screen.getByRole('button', { name: 'Drop' })
    fireEvent.click(control)
    expect(onPress).not.toHaveBeenCalled()
    expect(control.style.opacity).toBe('0.4')
    expect(control.getAttribute('aria-disabled')).toBe('true')
})

it('fires a long press after the hold and swallows the click that ends it', () => {
    vi.useFakeTimers()
    const onPress = vi.fn(), onLongPress = vi.fn()
    render(<MotionPressable onPress={onPress} onLongPress={onLongPress} delayLongPress={400} accessibilityLabel="Open player">Row</MotionPressable>)
    const control = screen.getByRole('button', { name: 'Open player' })
    fireEvent.pointerDown(control)
    act(() => { vi.advanceTimersByTime(399) })
    expect(onLongPress).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
    expect(onLongPress).toHaveBeenCalledOnce()
    fireEvent.pointerUp(control)
    fireEvent.click(control)
    expect(onPress).not.toHaveBeenCalled()
    fireEvent.pointerDown(control)
    act(() => { vi.advanceTimersByTime(100) })
    fireEvent.pointerUp(control)
    fireEvent.click(control)
    expect(onPress).toHaveBeenCalledOnce()
    expect(onLongPress).toHaveBeenCalledOnce()
})

it('maps the role and accessibility state onto the button', () => {
    render(<MotionPressable accessibilityRole="checkbox" aria-checked accessibilityLabel="Pick" accessibilityState={{ selected: true }} accessibilityHint="Adds the pick">Pick</MotionPressable>)
    const control = screen.getByRole('checkbox', { name: 'Pick' })
    expect(control.getAttribute('aria-checked')).toBe('true')
    expect(control.getAttribute('aria-selected')).toBe('true')
    expect(control.getAttribute('aria-description')).toBe('Adds the pick')
})
