// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { headingHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, expect, it, vi } from 'vitest'
import { DropPlayerPickerModal } from '@/components/DropPlayerPickerModal'
import { rosterPlayer } from '@/tests/helpers/fixtures'

vi.mock('@/components/player/PlayerAvatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PlayerAvatar: mockHost('PlayerAvatar') }) })
vi.mock('@/components/PosTag', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PosTag: mockHost('PosTag') }) })
vi.mock('@/components/ui/Button', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })
vi.mock('@/lib/players', () => ({ getEligiblePositions: () => [] }))
let screen: RenderResult

afterEach(async () => { await act(async () => screen?.unmount()) })

it('keeps drop and IR choices in the same order when roster rows arrive in another order', async () => {
    const make = (id: string, name: string) => rosterPlayer({ id, players: { ...rosterPlayer().players, display_name: name } })
    const adams = make('a', 'Adams'), baker = make('b', 'Baker')
    const roster = [baker, adams]
    const props = { visible: true, title: 'Add a player', roster, irMoveCandidates: roster, dropping: null, onDrop: vi.fn(), onMoveToIR: vi.fn(), onCancel: vi.fn() }
    const labels = () => findAllMocks(screen.baseElement, 'Button').map(node => node.props['aria-label'])
    const expected = ['Move Adams to IR and add player', 'Move Baker to IR and add player', 'Drop Adams', 'Drop Baker']
    await act(async () => { screen = render(React.createElement(DropPlayerPickerModal, props)) })
    expect(labels()).toEqual(expected)
    expect(roster).toEqual([baker, adams])
    await act(async () => screen.rerender(React.createElement(DropPlayerPickerModal, { ...props, roster: [adams, baker], irMoveCandidates: [adams, baker] })))
    expect(labels()).toEqual(expected)
})

vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:54321/functions/v1/api' }))

it('separates drop choices into Roster, IR and Taxi and hides empty sections', async () => {
    const make = (id: string, name: string, slot: { is_on_ir?: boolean; is_on_taxi?: boolean }) => rosterPlayer({ id, ...slot, players: { ...rosterPlayer().players, display_name: name } })
    const roster = [make('t', 'Taxi Tim', { is_on_taxi: true }), make('i', 'Injured Ian', { is_on_ir: true }), make('a', 'Active Amy', {})]
    const props = { visible: true, title: 'Add a player', roster, dropping: null, onDrop: vi.fn(), onCancel: vi.fn() }
    const sections = () => headingHosts(screen.baseElement).map(node => node.textContent)
    const drops = () => findAllMocks(screen.baseElement, 'Button').map(node => node.props['aria-label'])
    await act(async () => { screen = render(React.createElement(DropPlayerPickerModal, props)) })
    expect(sections()).toEqual(['Roster', 'IR', 'Taxi'])
    expect(drops()).toEqual(['Drop Active Amy', 'Drop Injured Ian', 'Drop Taxi Tim'])
    await act(async () => screen.rerender(React.createElement(DropPlayerPickerModal, { ...props, roster: [roster[2]] })))
    expect(sections()).toEqual(['Roster'])
})
