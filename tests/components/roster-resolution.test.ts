// @vitest-environment happy-dom
import '../helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RosterPlayerSheet } from '@/components/roster/RosterPlayerSheet'
import { FeedbackProvider } from '@/components/ui/feedback'
import { IRResolutionModal } from '@/components/IRResolutionModal'
import { DropPlayerPickerModal } from '@/components/DropPlayerPickerModal'
import { rosterPlayer } from '../helpers/fixtures'
import { findAllByLabel, findByLabel, labelOf, press, pressables, textHosts } from '../helpers/dom-tree'

vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: ({ children, visible, ...props }: React.PropsWithChildren<{ visible: boolean }>) => visible ? React.createElement(mockHost('Sheet'), props, children) : null }) })
const resolution = (props: React.ComponentProps<typeof IRResolutionModal>) => React.createElement(FeedbackProvider, {
    children: React.createElement(IRResolutionModal, props),
})
let screen: RenderResult
const taxi = rosterPlayer({ id: 'taxi', is_on_taxi: true })
taxi.players = { ...taxi.players, display_name: 'Taxi A', years_exp: 2, career_regular_season_games: 65, injury_status: 'Out' }
afterEach(async () => { await act(async () => screen?.unmount()) })

it('activates taxi through the drop workflow and keeps IR and taxi copy distinct', async () => {
    const active = rosterPlayer()
    const drop = vi.fn()
    const props = { visible: true, ineligibleIR: [taxi], activeRoster: [active], rosterSize: 1, pendingPlayerName: 'New player', onActivate: vi.fn(), onDropAndActivate: drop, onCancel: vi.fn() }
    await act(async () => { screen = render(resolution(props)) })
    await act(async () => await press(findByLabel(screen.baseElement, `Activate ${taxi.players.display_name}`)))
    expect(screen.baseElement.textContent).toContain('taxi')
    expect(screen.baseElement.textContent).not.toContain('from IR')
    await act(async () => await press(findByLabel(screen.baseElement, `Drop ${active.players.display_name}`)))
    expect(drop).not.toHaveBeenCalled()
    expect(screen.baseElement.textContent).toContain('Drop Player A to activate Taxi A?')
    expect(screen.baseElement.textContent).toMatch(/cannot return to your taxi/i)
    await act(async () => await press(findByLabel(screen.baseElement, 'Drop')))
    expect(drop).toHaveBeenCalledExactlyOnceWith(active, taxi)
})

it('offers direct Drop and Move to IR fixes for taxi and active overflow together', async () => {
    const active = rosterPlayer({ id: 'active' })
    active.players = { ...active.players, display_name: 'Active A' }
    const move = vi.fn(), drop = vi.fn()
    await act(async () => { screen = render(resolution({
        visible: true, ineligibleIR: [taxi], activeRoster: [active], rosterSize: 0, pendingPlayerName: '', irAvailable: true,
        onActivate: vi.fn(), onDropAndActivate: vi.fn(), onDrop: drop, onMoveToIR: move, onCancel: vi.fn(),
    })) })
    expect(screen.baseElement.textContent).toContain('over the limit')
    await act(async () => await press(findAllByLabel(screen.baseElement, `Move ${taxi.players.display_name} to IR`)[0]))
    expect(move).toHaveBeenCalledWith(taxi)
    await act(async () => await press(findAllByLabel(screen.baseElement, `Drop ${active.players.display_name}`)[0]))
    expect(drop).not.toHaveBeenCalled()
    expect(screen.baseElement.textContent).toContain('Drop Active A?')
    await act(async () => await press(findByLabel(screen.baseElement, 'Drop')))
    expect(drop).toHaveBeenCalledExactlyOnceWith(active)
})

it('puts taxi before drop choices and includes Add only with active room', async () => {
    const props = { visible: true, title: 'Add', roster: [rosterPlayer()], dropping: null, onDrop: vi.fn(), onAddToTaxi: vi.fn(), onAdd: vi.fn(), onCancel: vi.fn() }
    await act(async () => { screen = render(React.createElement(DropPlayerPickerModal, props)) })
    const actions = () => pressables(screen.baseElement).map(node => labelOf(node) ?? textHosts(node).map(text => text.textContent).join(''))
    expect(actions()).toEqual(['Add', 'Add to taxi', 'Drop Player A'])
    await act(async () => screen.rerender(React.createElement(DropPlayerPickerModal, { ...props, onAdd: undefined })))
    expect(actions()).toEqual(['Add to taxi', 'Drop Player A'])
})

it.each([true, false])('describes the add destination accurately with active room %s', async canAddActive => {
    const add = vi.fn(), taxi = vi.fn()
    await act(async () => { screen = render(React.createElement(DropPlayerPickerModal, {
        visible: true, title: 'Add Player B', roster: [rosterPlayer()], dropping: null,
        onDrop: vi.fn(), onAdd: canAddActive ? add : undefined, onAddToTaxi: taxi, onCancel: vi.fn(),
    })) })
    const text = textHosts(screen.baseElement).map(node => node.textContent)
    expect(text).toContain(canAddActive ? 'Choose where to add this player.' : 'Roster full')
    if (canAddActive) expect(text).not.toContain('Roster full')
    await act(async () => await press(pressables(screen.baseElement).find(node => labelOf(node) === 'Add to taxi')!))
    expect(taxi).toHaveBeenCalledOnce()
    expect(add).not.toHaveBeenCalled()
})

it('leaves age and experience out of the roster player sheet', async () => {
    const player = rosterPlayer()
    player.players = { ...player.players, birthdate: '1990-01-01', years_exp: 10 }
    await act(async () => { screen = render(React.createElement(RosterPlayerSheet, { player, actions: [], onClose: vi.fn() })) })
    const text = screen.baseElement.textContent
    expect(text).not.toContain('Yr 11')
    expect(text).not.toContain('"36"')
})

it.each(['trade', 'claim'] as const)('keeps the drop action disabled with its pending %s message', async (sourceKind) => {
    const player = { ...rosterPlayer(), assetLocks: [{ assetKind: 'player' as const, assetId: 'player', sourceKind,
        sourceId: 'reservation', reason: `Locked by ${sourceKind}. Cancel it to drop this player.` }] }
    await act(async () => { screen = render(React.createElement(RosterPlayerSheet, {
        player, actions: [{ key: 'drop', label: 'Drop player', icon: 'delete', onClick: vi.fn() }], onClose: vi.fn(),
    })) })
    expect((findByLabel(screen.baseElement, 'Drop player') as HTMLButtonElement).disabled).toBe(true)
    expect(findAllByLabel(screen.baseElement, `Locked by a pending ${sourceKind === 'trade' ? 'trade' : 'waiver claim'}`)).toHaveLength(1)
    expect(screen.baseElement.textContent).not.toContain('Cancel it to drop this player.')
})

it('labels Taxi drops and offers replacement when Active cannot accept the pickup', async () => {
    const drop = vi.fn()
    await act(async () => { screen = render(React.createElement(DropPlayerPickerModal, {
        visible: true, title: 'Add', roster: [taxi], dropping: null, onDrop: drop, onCancel: vi.fn(),
        destinations: () => ({ active: false, taxi: true, ir: false }),
    })) })
    expect(screen.baseElement.textContent).toContain('Taxi')
    const buttons = pressables(screen.baseElement)
    expect((buttons.find(node => labelOf(node) === 'Drop Taxi A')! as HTMLButtonElement).disabled).toBe(true)
    await act(async () => await press(buttons.find(node => labelOf(node) === 'Drop Taxi A and add to Taxi')!))
    expect(drop).toHaveBeenCalledExactlyOnceWith(taxi, 'taxi')
})
