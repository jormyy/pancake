import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { OtherMatchups } from '@/components/OtherMatchups'
import type { LeagueWeekMatchup } from '@/lib/scoring'
import { press, pressables, textHosts } from '@/tests/helpers/host-tree'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('@/lib/format', () => ({ formatPoints: (value: number | null) => String(value ?? 0) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let screen: ReactTestRenderer
const other: LeagueWeekMatchup = { id: 'other', homeMemberId: 'a', awayMemberId: 'b', homeTeamName: 'Owls', awayTeamName: 'Foxes', homePoints: 102, awayPoints: 97, isMine: false, isFinalized: false }
afterEach(async () => { await act(async () => screen?.unmount()) })
it('puts the own matchup first and opens it directly', async () => {
    const open = vi.fn()
    await act(async () => { screen = create(React.createElement(OtherMatchups, { matchups: [other, { ...other, id: 'own', isMine: true }], onOpen: open })) })
    const text = textHosts(screen.root).map(node => node.props.children)
    expect(text).toEqual(['Other matchups', 'Owls', '102', 'Foxes', '97', 'Owls', '102', 'Foxes', '97'])
    const entries = pressables(screen.root)
    expect(entries).toHaveLength(2)
    expect(entries[0].props['aria-selected']).toBe(true)
    await act(async () => press(entries[0]))
    expect(open).toHaveBeenCalledExactlyOnceWith('own')
})
it('keeps the own matchup selectable when it is the only matchup', async () => {
    await act(async () => { screen = create(React.createElement(OtherMatchups, { matchups: [{ ...other, isMine: true }], onOpen: vi.fn() })) })
    expect(pressables(screen.root)).toHaveLength(1)
})

it('moves the current outline to another matchup while keeping the viewer first', async () => {
    await act(async () => { screen = create(React.createElement(OtherMatchups, {
        matchups: [other, { ...other, id: 'own', isMine: true }], currentMatchupId: 'other', onOpen: vi.fn(),
    })) })
    const entries = pressables(screen.root)
    expect(entries.map(entry => entry.props['aria-selected'])).toEqual([false, true])
    // The selected class draws the strong primary outline.
    expect(String(entries[1].props.className).split(' ')).toContain('selected')
})

it('outlines only the current matchup and keeps it visible when it belongs to the viewer', async () => {
    await act(async () => { screen = create(React.createElement(OtherMatchups, {
        matchups: [{ ...other, id: 'own', isMine: true }, other], currentMatchupId: 'own', onOpen: vi.fn(),
    })) })
    const entries = pressables(screen.root)
    expect(entries).toHaveLength(2)
    expect(entries.map(entry => [entry.props['aria-selected'], entry.props['aria-current']])).toEqual([[true, 'true'], [false, undefined]])
    // The selected class draws the strong primary outline over the entry's thin border.
    expect(entries.map(entry => String(entry.props.className).split(' ').includes('selected'))).toEqual([true, false])
})
