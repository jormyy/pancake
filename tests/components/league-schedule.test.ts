// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { elements, labelOf, press, pressables, textHosts } from '@/tests/helpers/dom-tree'
import { findMock } from '@/tests/helpers/mock-host'
import { expect, it, vi } from 'vitest'
import { LeagueSchedule } from '@/components/league/LeagueSchedule'
import snapshot from '@/tests/fixtures/league-schedule.json'
import type { LeagueScheduleRow } from '@/lib/cache/view-types'

vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusScrollView: 'div' }))
vi.mock('@/components/ui/ListHeader', () => ({ ListHeader: 'div' }))
vi.mock('@/components/ui/Badge', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Badge: mockHost('Badge') }) })
vi.mock('@/components/ui', () => ({ usePageMetrics: () => ({ padX: 12 }) }))
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/components/Motion', () => ({ PressButton: 'button' }))

const cells = (row: RenderResult['root']) => textHosts(row).map(node => node.textContent ?? '')

it('renders ordered weeks, skipped weeks, scores, current state, and undecided playoffs from the SQL snapshot', async () => {
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LeagueSchedule, { rows: snapshot as LeagueScheduleRow[] })) })
    const rows = elements(screen.baseElement).filter(node => node.getAttribute('role') === 'listitem')
    expect(rows).toHaveLength(20)
    expect(rows.map(row => row.getAttribute('aria-label'))).toEqual(snapshot.map(row => {
        if (row.status === 'skipped') return `Week ${row.weekNumber}, skipped`
        const score = `${Math.round(row.myPoints ?? 0)}–${Math.round(row.opponentPoints ?? 0)}`
        const result = row.status === 'win' ? `W ${score}` : row.status === 'loss' ? `L ${score}` : row.status === 'tie' ? `T ${score}` : row.status === 'live' ? `Live ${score}` : row.status === 'playoffs' ? 'Playoffs' : 'Upcoming'
        return `Week ${row.weekNumber}${row.isCurrent ? ', current week' : ''}${row.opponentTeamName ? `, ${row.opponentTeamName}` : ''}, ${result}`
    }))
    expect(cells(rows[0])).toEqual(['1', 'No matchup', 'Skipped'])
    expect(textHosts(rows[0])[1].className).toContain('placeholder')
    expect(rows[4].className).toContain('rowMe')
    expect(rows[5].className).not.toContain('rowMe')
    expect(rows[16].getAttribute('aria-label')).not.toContain('Cedar Owls')
    await act(async () => screen.unmount())
})

it('keeps missing regular matchups pending or upcoming and playoff placeholders unchanged', async () => {
    const rows: LeagueScheduleRow[] = ['pending', 'upcoming', 'playoffs'].map((status, index) => ({
        weekNumber: index + 1, opponentTeamName: null, isCurrent: false, status: status as LeagueScheduleRow['status'], myPoints: null, opponentPoints: null,
    }))
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LeagueSchedule, { rows })) })
    const items = elements(screen.baseElement).filter(node => node.getAttribute('role') === 'listitem')
    expect(items.map(row => row.getAttribute('aria-label'))).toEqual(['Week 1, Pending', 'Week 2, Upcoming', 'Week 3, Playoffs'])
    expect(items.map(cells)).toEqual([
        ['1', 'To be decided', 'Pending'], ['2', 'To be decided', 'Upcoming'], ['3', '—', 'Playoffs'],
    ])
    await act(async () => screen.unmount())
})

it('announces a current skipped week without a matchup or score', async () => {
    const rows: LeagueScheduleRow[] = [{ weekNumber: 5, opponentTeamName: null, isCurrent: true, status: 'skipped', myPoints: null, opponentPoints: null }]
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LeagueSchedule, { rows })) })
    const row = elements(screen.baseElement).find(node => node.getAttribute('role') === 'listitem')
    expect(row.getAttribute('aria-label')).toBe('Week 5, skipped')
    expect(cells(row)).toEqual(['5', 'No matchup', 'Skipped'])
    expect(findMock(row, 'Badge').props.label).toBe('Now')
    await act(async () => screen.unmount())
})

it('shows an empty state before a season calendar exists', async () => {
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LeagueSchedule, { rows: [] })) })
    expect(findMock(screen.baseElement, 'EmptyState').props.message).toBe('No schedule yet.')
    await act(async () => screen.unmount())
})

it('opens the selected matchup and leaves placeholders without an action', async () => {
    const onOpenMatchup = vi.fn()
    const rows = [
        { weekNumber: 3, matchupId: 'matchup-3', opponentTeamName: 'Cedar Owls', isCurrent: true, status: 'live', myPoints: 123, opponentPoints: 117 },
        { weekNumber: 4, matchupId: null, opponentTeamName: null, isCurrent: false, status: 'upcoming', myPoints: null, opponentPoints: null },
    ] as LeagueScheduleRow[]
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LeagueSchedule, { rows, onOpenMatchup } as React.ComponentProps<typeof LeagueSchedule>)) })
    try {
        const actions = pressables(screen.baseElement)
        expect(actions).toHaveLength(1)
        expect(labelOf(actions[0])).toContain('Week 3')
        expect(labelOf(actions[0])).toContain('Cedar Owls')
        await act(async () => await press(actions[0]))
        expect(onOpenMatchup).toHaveBeenCalledExactlyOnceWith('matchup-3')
    } finally {
        await act(async () => screen.unmount())
    }
})
