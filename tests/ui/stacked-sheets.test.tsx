// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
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
