// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LeagueMoreCard } from '@/components/league/LeagueMoreCard'

afterEach(cleanup)

it('keeps the wider League More card and its existing order', () => {
    const onSelect = vi.fn()
    const screen = render(React.createElement(LeagueMoreCard, { onSelect, activeTab: 'picks' }))
    expect(screen.getByRole('heading', { name: 'More' })).toBeTruthy()
    const rows = screen.getAllByRole('button')
    expect(rows.map(row => row.getAttribute('aria-label'))).toEqual(['Activity', 'Picks', 'History', 'Draft', 'Settings'])
    expect(rows.every(row => row.getAttribute('type') === 'button')).toBe(true)
    fireEvent.click(rows[3])
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('draft')
})

it('opens the five approved phone tools in order, keeping season History distinct from Activity', () => {
    const onSelect = vi.fn()
    const screen = render(React.createElement(LeagueMoreCard, { onSelect, phone: true }))
    const group = screen.getByRole('group', { name: 'League tools' })
    const buttons = within(group).getAllByRole('button')
    expect(buttons.map(button => button.textContent)).toEqual(['Picks', 'Draft', 'History', 'Activity', 'Settings'])
    expect(screen.queryByRole('heading', { name: 'More' })).toBeNull()
    for (const button of buttons) fireEvent.click(button)
    expect(onSelect.mock.calls).toEqual([['picks'], ['draft'], ['seasons'], ['history'], ['settings']])
})
