// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TextField } from '@/components/ui/TextField'

afterEach(cleanup)

it('renders a multiline field as a one-row textarea that reports its text', () => {
    const onChangeText = vi.fn()
    render(<TextField multiline accessibilityLabel="Note" value="" onChangeText={onChangeText} maxLength={280} editable={false} />)
    const field = screen.getByLabelText('Note')
    expect(field.tagName).toBe('TEXTAREA')
    expect(field.getAttribute('rows')).toBe('1')
    expect(field.hasAttribute('type')).toBe(false)
    expect(field.hasAttribute('readonly')).toBe(true)
    fireEvent.change(field, { target: { value: 'Young\nguards' } })
    expect(onChangeText).toHaveBeenCalledWith('Young\nguards')
})

it('keeps a single-line field an input with its keyboard type', () => {
    render(<TextField accessibilityLabel="Amount" keyboardType="numeric" />)
    const field = screen.getByLabelText('Amount')
    expect(field.tagName).toBe('INPUT')
    expect(field.getAttribute('inputmode')).toBe('numeric')
})
