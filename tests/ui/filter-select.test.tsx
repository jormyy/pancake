// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import React, { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { FilterSelect, MultiSelect } from '@/components/ui/FilterSelect'

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, StyleSheet: { create: (styles: unknown) => styles } }))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: () => null }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ visible, children }: React.PropsWithChildren<{ visible: boolean }>) => visible ? children : null }))
afterEach(cleanup)

const button = (name: string) => screen.getByRole('button', { name })
const checkbox = (name: string) => screen.getByRole('checkbox', { name })

it('announces each team checkbox state after selection and Clear', () => {
    const Probe = () => {
        const [selected, setSelected] = useState<string[]>([])
        return <MultiSelect label="Team" selected={selected} onChange={setSelected}
            options={[{ key: 'ATL', label: 'Atlanta' }, { key: 'BOS', label: 'Boston' }]}
            renderLeading={(team) => <img alt="" data-testid={`logo-${team}`} />} />
    }
    render(<Probe />)
    fireEvent.click(button('Team: All'))
    expect(checkbox('Atlanta').querySelector('[data-testid="logo-ATL"]')).toBeTruthy()
    expect(checkbox('Boston').querySelector('[data-testid="logo-BOS"]')).toBeTruthy()
    expect(checkbox('Atlanta').getAttribute('aria-checked')).toBe('false')
    fireEvent.click(checkbox('Atlanta'))
    expect(checkbox('Atlanta').getAttribute('aria-checked')).toBe('true')
    expect(checkbox('Boston').getAttribute('aria-checked')).toBe('false')
    expect(button('Team: Atlanta')).toBeTruthy()
    fireEvent.click(button('Clear Team'))
    expect(checkbox('Atlanta').getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByRole('button', { name: 'Clear Team' })).toBeNull()
})

it('announces the current single-choice filter when its sheet reopens', () => {
    const Probe = () => {
        const [value, setValue] = useState('all')
        return <FilterSelect label="Health" value={value} onChange={setValue}
            options={[{ key: 'all', label: 'All' }, { key: 'out', label: 'Out' }]} />
    }
    render(<Probe />)
    fireEvent.click(button('Health: All'))
    expect(button('All').getAttribute('aria-pressed')).toBe('true')
    expect(button('Out').getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(button('Out'))
    expect(screen.queryByRole('button', { name: 'Out' })).toBeNull()
    fireEvent.click(button('Health: Out'))
    expect(button('Out').getAttribute('aria-pressed')).toBe('true')
    expect(button('All').getAttribute('aria-pressed')).toBe('false')
})

it('marks only a non-default chip active and shows its choice', () => {
    render(<>
        <FilterSelect variant="chip" label="Health" value="all" onChange={() => {}} options={[{ key: 'all', label: 'All' }, { key: 'out', label: 'Out' }]} />
        <FilterSelect variant="chip" label="Status" value="out" onChange={() => {}} options={[{ key: 'all', label: 'All' }, { key: 'out', label: 'Out' }]} />
    </>)
    expect(button('Health: All').className).not.toContain('chipActive')
    expect(button('Health: All').textContent).toBe('Health')
    expect(button('Status: Out').className).toContain('chipActive')
    expect(button('Status: Out').textContent).toBe('Out')
})
