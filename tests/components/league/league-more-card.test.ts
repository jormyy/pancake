// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { labelOf, press, pressables } from '@/tests/helpers/dom-tree'
import { findMock } from '@/tests/helpers/mock-host'
import { expect, it, vi } from 'vitest'
import { LeagueMoreCard } from '@/components/league/LeagueMoreCard'

vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/components/ui/Card', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Card: mockHost('Card') }) })
vi.mock('@/components/ui/SectionBand', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ SectionBand: mockHost('SectionBand') }) })


it('lists every League view outside the primary sections and opens the chosen one', async () => {
    const onSelect = vi.fn()
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LeagueMoreCard, { onSelect, activeTab: 'picks' })) })
    try {
        expect(findMock(screen.baseElement, 'SectionBand').props.label).toBe('More')
        const rows = pressables(screen.baseElement)
        expect(rows.map(labelOf)).toEqual(['Activity', 'Picks', 'History', 'Draft', 'Settings'])
        expect(rows.every(row => (row as HTMLButtonElement).type === 'button')).toBe(true)
        await act(async () => await press(rows[3]))
        expect(onSelect).toHaveBeenCalledExactlyOnceWith('draft')
    } finally {
        await act(async () => screen.unmount())
    }
})
