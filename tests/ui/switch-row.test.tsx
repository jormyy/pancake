// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SwitchRow } from '@/components/ui/SwitchRow'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
afterEach(cleanup)

it('makes the whole row one labelled switch that toggles on press', () => {
    const onValueChange = vi.fn()
    render(<SwitchRow accessibilityLabel="Receive this auction player into taxi" value onValueChange={onValueChange}>Receive this auction player into taxi</SwitchRow>)
    const row = screen.getByRole('switch', { name: 'Receive this auction player into taxi' })
    expect(row.tagName).toBe('BUTTON')
    expect(row.getAttribute('aria-checked')).toBe('true')
    expect(row.className).toContain('row')
    fireEvent.click(row)
    expect(onValueChange).toHaveBeenCalledWith(false)
})

it('offers one focus stop: the drawn switch is hidden decoration', () => {
    render(<SwitchRow accessibilityLabel="Place on IR" value={false} onValueChange={() => {}}>Place on IR</SwitchRow>)
    expect(screen.getAllByRole('switch')).toHaveLength(1)
    expect(document.querySelectorAll('input, [tabindex]')).toHaveLength(0)
    expect(document.querySelector('[aria-hidden="true"]')?.className).toContain('switch')
})

it('does not toggle while disabled', () => {
    const onValueChange = vi.fn()
    render(<SwitchRow accessibilityLabel="Place on IR" value disabled onValueChange={onValueChange}>Place on IR</SwitchRow>)
    const row = screen.getByRole('switch')
    expect((row as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(row)
    expect(onValueChange).not.toHaveBeenCalled()
})
