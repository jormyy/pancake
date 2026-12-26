// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { elements, isOneLine, textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { expect, it, vi } from 'vitest'
import { LeagueSchedule } from '@/components/league/LeagueSchedule'
import type { LeagueScheduleRow } from '@/lib/cache/view-types'

vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusScrollView: 'div' }))
vi.mock('@/components/ui/ListHeader', () => ({ ListHeader: 'div' }))
vi.mock('@/components/ui/Badge', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Badge: mockHost('Badge') }) })
vi.mock('@/components/ui', () => ({ usePageMetrics: () => ({ padX: 12 }) }))
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/components/Motion', () => ({ PressButton: 'button' }))


const classes = (node: { props: { className?: string } }) => String(node.className ?? '').split(' ')
const cells = (node: Parameters<typeof textHosts>[0]) => textHosts(node).map(text => (text.textContent ?? ''))

const rows = [
    { weekNumber: 3, matchupId: 'matchup-3', opponentTeamName: 'Cedar Owls', isCurrent: true, status: 'live', myPoints: 123, opponentPoints: 117 },
    { weekNumber: 4, matchupId: null, opponentTeamName: null, isCurrent: false, status: 'upcoming', myPoints: null, opponentPoints: null },
] as LeagueScheduleRow[]

it('keeps each week on one line with the Now marker beside the opponent', async () => {
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LeagueSchedule, { rows })) })
    try {
        const row = elements(screen.baseElement).filter(node => node.getAttribute('role') === 'listitem')[0]
        // The row and opponent classes lay each out as one centered row (tools/parity/cases/LeagueTables.tsx shows the week).
        expect(classes(row)).toContain('row')
        const badge = findMock(row, 'Badge')
        const opponentCell = badge.parentElement!
        expect(classes(opponentCell)).toContain('opponent')
        expect(cells(opponentCell)).toEqual(['Cedar Owls'])
        expect(cells(row)).toEqual(['3', 'Cedar Owls', 'Live', '123', '117'])
    } finally {
        await act(async () => screen.unmount())
    }
})

it('truncates a 30-character opponent name on one row at phone width', async () => {
    const longRows = [{ weekNumber: 5, matchupId: 'matchup-5', opponentTeamName: 'Dickenballs Dynasty Squad XXIV', isCurrent: true, status: 'win', myPoints: 123, opponentPoints: 117 }] as LeagueScheduleRow[]
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LeagueSchedule, { rows: longRows })) })
    try {
        const row = elements(screen.baseElement).filter(node => node.getAttribute('role') === 'listitem')[0]
        // The opponentName class shrinks the name beside the Now badge.
        const name = textHosts(row)[1]
        expect((name.textContent ?? '')).toBe('Dickenballs Dynasty Squad XXIV')
        expect(isOneLine(name)).toBe(true)
        expect(classes(name)).toContain('opponentName')
        expect(findAllMocks(row, 'Badge')).toHaveLength(1)
        expect(cells(row)).toEqual(['5', 'Dickenballs Dynasty Squad XXIV', 'W', '123', '117'])
    } finally {
        await act(async () => screen.unmount())
    }
})
