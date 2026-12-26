// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TextField } from '@/components/ui/TextField'

afterEach(cleanup)

it('renders a multiline field as a one-row textarea that reports its text', () => {
    const onChange = vi.fn()
    render(<TextField multiline aria-label="Note" value="" onChange={onChange} maxLength={280} readOnly />)
    const field = screen.getByLabelText('Note')
    expect(field.tagName).toBe('TEXTAREA')
    expect(field.getAttribute('rows')).toBe('1')
    expect(field.hasAttribute('type')).toBe(false)
    expect(field.hasAttribute('readonly')).toBe(true)
    fireEvent.change(field, { target: { value: 'Young\nguards' } })
    expect(onChange).toHaveBeenCalledWith('Young\nguards')
})

it('keeps a single-line field an input with its keyboard type', () => {
    render(<TextField aria-label="Amount" inputMode="numeric" />)
    const field = screen.getByLabelText('Amount')
    expect(field.tagName).toBe('INPUT')
    expect(field.getAttribute('inputmode')).toBe('numeric')
})

it('submits a single-line field on Enter and ends editing when it blurs, as react-native-web did', () => {
    const onSubmit = vi.fn()
    const onBlur = vi.fn()
    render(<TextField aria-label="Custom timer seconds" onSubmit={onSubmit} onBlur={onBlur} />)
    const field = screen.getByLabelText('Custom timer seconds')
    field.focus()
    fireEvent.keyDown(field, { key: 'a' })
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledOnce()
    expect(document.activeElement).not.toBe(field)
    expect(onBlur).toHaveBeenCalledOnce()
})

it('keeps Enter for line breaks in a multiline field', () => {
    const onSubmit = vi.fn()
    render(<TextField multiline aria-label="Note" onSubmit={onSubmit} />)
    fireEvent.keyDown(screen.getByLabelText('Note'), { key: 'Enter' })
    expect(onSubmit).not.toHaveBeenCalled()
})
