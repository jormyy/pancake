import React from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { LeagueSchedule } from '@/components/league/LeagueSchedule'
import snapshot from '@/tests/fixtures/league-schedule.json'
import type { LeagueScheduleRow } from '@/lib/cache/view-types'
import { labelOf, press, pressables, textHosts } from '@/tests/helpers/host-tree'

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: 'View', Text: 'Text', StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 } }))
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusScrollView: 'ScrollView' }))
vi.mock('@/components/ui/ListHeader', () => ({ ListHeader: 'View' }))
vi.mock('@/components/ui/Badge', () => ({ Badge: 'Badge' }))
vi.mock('@/components/ui', () => ({ usePageMetrics: () => ({ padX: 12 }) }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState', StatusEmptyState: 'StatusEmptyState' }))
vi.mock('@/components/Motion', () => ({ MotionPressable: 'Pressable' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const cells = (row: ReturnType<typeof create>['root']) => textHosts(row).map(node => node.children.join(''))

it('renders ordered weeks, skipped weeks, scores, current state, and undecided playoffs from the SQL snapshot', async () => {
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(LeagueSchedule, { rows: snapshot as LeagueScheduleRow[] })) })
    const rows = screen.root.findAll(node => node.props.role === 'listitem')
    expect(rows).toHaveLength(20)
    expect(rows.map(row => row.props['aria-label'])).toEqual(snapshot.map(row => {
        if (row.status === 'skipped') return `Week ${row.weekNumber}, skipped`
        const score = `${Math.round(row.myPoints ?? 0)}–${Math.round(row.opponentPoints ?? 0)}`
        const result = row.status === 'win' ? `W ${score}` : row.status === 'loss' ? `L ${score}` : row.status === 'tie' ? `T ${score}` : row.status === 'live' ? `Live ${score}` : row.status === 'playoffs' ? 'Playoffs' : 'Upcoming'
        return `Week ${row.weekNumber}${row.isCurrent ? ', current week' : ''}${row.opponentTeamName ? `, ${row.opponentTeamName}` : ''}, ${result}`
    }))
    expect(cells(rows[0])).toEqual(['1', 'No matchup', 'Skipped'])
    expect(textHosts(rows[0])[1].props.className).toContain('placeholder')
    expect(rows[4].props.className).toContain('rowMe')
    expect(rows[5].props.className).not.toContain('rowMe')
    expect(rows[16].props['aria-label']).not.toContain('Cedar Owls')
    await act(async () => screen.unmount())
})

it('keeps missing regular matchups pending or upcoming and playoff placeholders unchanged', async () => {
    const rows: LeagueScheduleRow[] = ['pending', 'upcoming', 'playoffs'].map((status, index) => ({
        weekNumber: index + 1, opponentTeamName: null, isCurrent: false, status: status as LeagueScheduleRow['status'], myPoints: null, opponentPoints: null,
    }))
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(LeagueSchedule, { rows })) })
    const items = screen.root.findAll(node => node.props.role === 'listitem')
    expect(items.map(row => row.props['aria-label'])).toEqual(['Week 1, Pending', 'Week 2, Upcoming', 'Week 3, Playoffs'])
    expect(items.map(cells)).toEqual([
        ['1', 'To be decided', 'Pending'], ['2', 'To be decided', 'Upcoming'], ['3', '—', 'Playoffs'],
    ])
    await act(async () => screen.unmount())
})

it('announces a current skipped week without a matchup or score', async () => {
    const rows: LeagueScheduleRow[] = [{ weekNumber: 5, opponentTeamName: null, isCurrent: true, status: 'skipped', myPoints: null, opponentPoints: null }]
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(LeagueSchedule, { rows })) })
    const row = screen.root.find(node => node.props.role === 'listitem')
    expect(row.props['aria-label']).toBe('Week 5, skipped')
    expect(cells(row)).toEqual(['5', 'No matchup', 'Skipped'])
    expect(row.findByType('Badge' as React.ElementType).props.label).toBe('Now')
    await act(async () => screen.unmount())
})

it('shows an empty state before a season calendar exists', async () => {
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(LeagueSchedule, { rows: [] })) })
    expect(screen.root.findByType('EmptyState' as React.ElementType).props.message).toBe('No schedule yet.')
    await act(async () => screen.unmount())
})

it('opens the selected matchup and leaves placeholders without an action', async () => {
    const onOpenMatchup = vi.fn()
    const rows = [
        { weekNumber: 3, matchupId: 'matchup-3', opponentTeamName: 'Cedar Owls', isCurrent: true, status: 'live', myPoints: 123, opponentPoints: 117 },
        { weekNumber: 4, matchupId: null, opponentTeamName: null, isCurrent: false, status: 'upcoming', myPoints: null, opponentPoints: null },
    ] as LeagueScheduleRow[]
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(LeagueSchedule, { rows, onOpenMatchup } as React.ComponentProps<typeof LeagueSchedule>)) })
    try {
        const actions = pressables(screen.root)
        expect(actions).toHaveLength(1)
        expect(labelOf(actions[0])).toContain('Week 3')
        expect(labelOf(actions[0])).toContain('Cedar Owls')
        await act(async () => press(actions[0]))
        expect(onOpenMatchup).toHaveBeenCalledExactlyOnceWith('matchup-3')
    } finally {
        await act(async () => screen.unmount())
    }
})
