// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { PlayerPeriodControl } from '@/components/players/PlayerPeriodControl'

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, StyleSheet: { create: (styles: unknown) => styles } }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: () => null }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ visible, children }: React.PropsWithChildren<{ visible: boolean }>) => visible ? <div role="dialog">{children}</div> : null }))
afterEach(cleanup)

it('opens the period sheet, marks the current choice, and picks another', () => {
    const onChange = vi.fn()
    render(<PlayerPeriodControl period={{ kind: 'current' }} seasons={[2026]} today="2026-12-24" label="Player A period" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Player A period: This season' }))
    expect(screen.getByRole('button', { name: 'This season' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Past 7 days' }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'Past 7 days' }))
    expect(onChange).toHaveBeenCalledWith({ kind: 'recent', days: 7 })
    expect(screen.queryByRole('dialog')).toBeNull()
})

it('starts custom dates on the last 30 days', () => {
    const onChange = vi.fn()
    render(<PlayerPeriodControl period={{ kind: 'current' }} seasons={[]} today="2026-12-24" label="Period" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Period: This season' }))
    fireEvent.click(screen.getByRole('button', { name: 'Custom dates' }))
    expect(onChange).toHaveBeenCalledWith({ kind: 'custom', from: '2026-11-25', to: '2026-12-24' })
})

it('applies a valid custom range and explains an inverted one', () => {
    const onChange = vi.fn()
    render(<PlayerPeriodControl period={{ kind: 'custom', from: '2026-12-01', to: '2026-12-10' }} seasons={[]} today="2026-12-24" label="Period" onChange={onChange} />)
    fireEvent.change(screen.getByLabelText('Period end date'), { target: { value: '2026-12-15' } })
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'custom', from: '2026-12-01', to: '2026-12-15' })
    onChange.mockClear()
    fireEvent.change(screen.getByLabelText('Period start date'), { target: { value: '2026-12-20' } })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe('Start must be on or before end.')
})
