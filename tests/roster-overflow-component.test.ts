import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { RosterTrimBanner } from '@/components/roster/RosterTrimBanner'
import type { RosterPlayer } from '@/lib/roster'
import { labelOf, press, pressables } from './helpers/host-tree'

vi.mock('react-native', () => ({ Image: 'Image',
    Platform: { OS: 'ios' },
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    StyleSheet: { create: (styles: unknown) => styles },
    Text: 'Text',
    View: 'View',
}))
vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => null }))
vi.mock('@/lib/roster', () => ({ isIREligible: () => false }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const player = (id: string): RosterPlayer => ({
    id: `roster-${id}`,
    is_on_ir: false,
    is_on_taxi: false,
    acquired_via: 'trade',
    players: {
        id,
        display_name: id,
        nba_team: 'LAL',
        position: 'PG',
        eligible_positions: ['PG'],
        injury_status: null,
        nba_id: null,
        nba_draft_number: null,
        years_exp: 1,
    },
})

describe('roster overflow recovery ownership', () => {
    it('disables every recovery action while any roster mutation is in flight', async () => {
        let renderer!: ReactTestRenderer
        const onDrop = vi.fn()
        const props = { players: [player('one'), player('two')], excess: 1, irAvailable: false,
            busyId: 'roster-one', onDrop, onMoveToIR: vi.fn() }
        await act(async () => {
            renderer = create(React.createElement(RosterTrimBanner, props))
        })
        const dropActions = renderer.root.findAll((node) =>
            (node.type === ('Pressable' as React.ElementType) || node.type === ('button' as React.ElementType)) && String(labelOf(node) ?? '').startsWith('Drop '))

        expect(dropActions).toHaveLength(2)
        expect(dropActions.every((node) => node.props.disabled === true)).toBe(true)
        await act(async () => { renderer.update(React.createElement(RosterTrimBanner, { ...props, busyId: null })) })
        const ready = pressables(renderer.root)
        expect(ready).toHaveLength(2)
        expect(ready.every(node => node.props.disabled === false)).toBe(true)
        await act(async () => { press(ready[1]) })
        expect(onDrop).toHaveBeenCalledWith(props.players[1])
        await act(async () => { renderer.unmount() })
    })
})

it('lists invalid reserve players with Activate and Drop even without active overflow', async () => {
    const taxi = { ...player('taxi'), is_on_taxi: true }
    const onActivate = vi.fn()
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(React.createElement(RosterTrimBanner, {
        players: [], excess: 0, irAvailable: false, busyId: null, onDrop: vi.fn(), onMoveToIR: vi.fn(), onActivate,
        problems: [{ kind: 'taxi', player: taxi, message: 'taxi no longer qualifies for taxi.' }],
    })) })
    const activate = renderer.root.findByProps({ accessibilityLabel: 'Activate taxi' })
    expect(renderer.root.findAllByProps({ accessibilityLabel: 'Drop taxi' }).length).toBeGreaterThan(0)
    await act(async () => activate.props.onPress())
    expect(onActivate).toHaveBeenCalledWith(taxi)
    await act(async () => renderer.unmount())
})
