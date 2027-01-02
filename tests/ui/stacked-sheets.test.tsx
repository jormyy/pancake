// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { FilterSelect } from '@/components/ui/FilterSelect'
import { Sheet } from '@/components/ui/Sheet'

afterEach(cleanup)

function Filters() {
    const [open, setOpen] = useState(false)
    const [position, setPosition] = useState('ALL')
    return <>
        <button onClick={() => setOpen(true)}>Show filters</button>
        <Sheet title="Filters" visible={open} onClose={() => setOpen(false)}>
            <FilterSelect label="Position" value={position} onChange={setPosition}
                options={[{ key: 'ALL', label: 'All' }, { key: 'PG', label: 'PG' }]} />
        </Sheet>
    </>
}

it.each([
    { key: 'Tab', shiftKey: false },
    { key: 'Shift+Tab', shiftKey: true },
])('moves $key past disabled destinations but keeps the first legend and link reachable', ({ shiftKey }) => {
    render(<Sheet visible title="Draft" onClose={() => {}}>
        <button>Retry</button>
        <fieldset disabled>
            <legend><button>Review</button></legend>
            <button role="tab" tabIndex={0}>Active</button>
            <a href="#rules">Rules</a>
        </fieldset>
        <button>Cancel</button>
    </Sheet>)
    const active = screen.getByRole('tab', { name: 'Active' })
    // happy-dom only checks the button's own attribute for :disabled, not its fieldset.
    const matches = active.matches.bind(active)
    vi.spyOn(active, 'matches').mockImplementation(selector =>
        selector === ':disabled' ? active.closest('fieldset')!.disabled : matches(selector))

    const stops = ['Retry', 'Review', 'Rules', 'Cancel'].map(name => screen.getByText(name))
    if (shiftKey) stops.reverse()
    stops[0].focus()
    for (const next of stops.slice(1)) {
        fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey })
        expect(document.activeElement).toBe(next)
    }
})

it('keeps Tab inside the Players position picker and returns through one sheet per Escape', () => {
    render(<Filters />)
    const filters = screen.getByRole('button', { name: 'Show filters' })
    filters.focus()
    fireEvent.click(filters)
    const position = screen.getByRole('button', { name: 'Position: All' })
    position.focus()
    fireEvent.click(position)
    const picker = screen.getByRole('dialog', { name: 'Position' })
    const pg = screen.getByRole('button', { name: 'PG' })
    pg.focus()
    expect(document.activeElement === pg).toBe(true)
    for (const shiftKey of [false, true]) {
        fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey })
        expect(picker.contains(document.activeElement)).toBe(true)
    }
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Position' })).toBeNull()
    expect(document.activeElement === position).toBe(true)
    fireEvent.keyDown(position, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement === filters).toBe(true)
})
