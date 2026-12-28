// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { elements, labelOf, press, pressables } from '@/tests/helpers/dom-tree'
import { describe, expect, it, vi } from 'vitest'
import { RosterTrimBanner } from '@/components/roster/RosterTrimBanner'
import type { RosterPlayer } from '@/lib/roster'

vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => null }))
vi.mock('@/lib/roster', () => ({ isIREligible: () => false }))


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
        let renderer!: RenderResult
        const onDrop = vi.fn()
        const props = { players: [player('one'), player('two')], excess: 1, irAvailable: false,
            busyId: 'roster-one', onDrop, onMoveToIR: vi.fn() }
        await act(async () => {
            renderer = render(React.createElement(RosterTrimBanner, props))
        })
        const dropActions = elements(renderer.baseElement).filter((node) =>
            (node.tagName === 'BUTTON') && String(labelOf(node) ?? '').startsWith('Drop '))

        expect(dropActions).toHaveLength(2)
        expect(dropActions.every((node) => (node as HTMLButtonElement).disabled === true)).toBe(true)
        await act(async () => { renderer.rerender(React.createElement(RosterTrimBanner, { ...props, busyId: null })) })
        const ready = pressables(renderer.baseElement)
        expect(ready).toHaveLength(2)
        expect(ready.every(node => (node as HTMLButtonElement).disabled === false)).toBe(true)
        await act(async () => { await press(ready[1]) })
        expect(onDrop).toHaveBeenCalledWith(props.players[1])
        await act(async () => { renderer.unmount() })
    })
})

it('lists invalid reserve players with Activate and Drop even without active overflow', async () => {
    const taxi = { ...player('taxi'), is_on_taxi: true }
    const onActivate = vi.fn()
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(RosterTrimBanner, {
        players: [], excess: 0, irAvailable: false, busyId: null, onDrop: vi.fn(), onMoveToIR: vi.fn(), onActivate,
        problems: [{ kind: 'taxi', player: taxi, message: 'taxi no longer qualifies for taxi.' }],
    })) })
    const activate = renderer.baseElement.querySelector<HTMLElement>('[aria-label="Activate taxi"]')!
    expect([...renderer.baseElement.querySelectorAll<HTMLElement>('[aria-label="Drop taxi"]')].length).toBeGreaterThan(0)
    await act(async () => fireEvent.click(activate))
    expect(onActivate).toHaveBeenCalledWith(taxi)
    await act(async () => renderer.unmount())
})
