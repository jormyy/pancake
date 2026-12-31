// @vitest-environment happy-dom
import '../helpers/native-component-mocks'
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { elements, buttonsNamed } from '@/tests/helpers/dom-tree'
import { findMock } from '@/tests/helpers/mock-host'
import { afterEach, expect, it, vi } from 'vitest'
import { IRResolutionModal } from '@/components/IRResolutionModal'
import { rosterPlayer } from '../helpers/fixtures'

vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: ({ children, visible, ...props }: React.PropsWithChildren<{ visible: boolean }>) => visible ? React.createElement(mockHost('Sheet'), props, children) : null }) })

let screen: RenderResult
afterEach(async () => { await act(async () => screen?.unmount()) })

const healthyIr = rosterPlayer({ id: 'ir', is_on_ir: true })
healthyIr.players = { ...healthyIr.players, display_name: 'Healthy Vet', injury_status: null }
const injured = rosterPlayer({ id: 'injured' })
injured.players = { ...injured.players, display_name: 'Injured Star', injury_status: 'Out' }
const taxi = rosterPlayer({ id: 'taxi', is_on_taxi: true })
taxi.players = { ...taxi.players, display_name: 'Taxi Guy', injury_status: 'Out' }

const props = (overrides: Record<string, unknown> = {}) => ({
    visible: true, ineligibleIR: [healthyIr], activeRoster: [injured], rosterSize: 1, pendingPlayerName: '',
    onActivate: vi.fn(), onDropAndActivate: vi.fn(), onSwapWithInjured: vi.fn(), onDrop: vi.fn(), onCancel: vi.fn(),
    ...overrides,
})

const swapLabels = () => elements(screen.baseElement).filter((node) => (node.getAttribute('aria-label') ?? '').startsWith('Swap '))

it('offers a swap with an injured active player when the bench is full', async () => {
    const swap = vi.fn()
    await act(async () => { screen = render(React.createElement(IRResolutionModal, props({ onSwapWithInjured: swap }))) })
    expect(swapLabels().length).toBeGreaterThan(0)
    await act(async () => fireEvent.click([...screen.baseElement.querySelectorAll<HTMLElement>('[aria-label="Swap Healthy Vet with Injured Star"]')][0]))
    expect(swap).toHaveBeenCalledExactlyOnceWith(healthyIr, injured)
})

it('keeps long swap choices within the action column and separate from the player and Drop', async () => {
    const partner = rosterPlayer({
        id: 'other',
        players: { ...injured.players, id: 'other', display_name: 'Maximilian Sample-Rivers' },
    })
    const options = props({ activeRoster: [injured, partner], rosterSize: 2 })
    await act(async () => {
        screen = render(React.createElement(IRResolutionModal, options))
    })

    expect(screen.getByRole('button', { name: 'Drop Healthy Vet' })).toBeTruthy()
    fireEvent.click(screen.getByTestId('player-name-line'))
    expect(options.onSwapWithInjured).not.toHaveBeenCalled()
    for (const candidate of [injured, partner]) {
        const name = candidate.players.display_name
        const button = screen.getByRole('button', { name: `Swap Healthy Vet with ${name}` })
        const label = screen.getByText(`Swap with ${name}`)
        expect(getComputedStyle(button).maxWidth).toBe('100%')
        expect(getComputedStyle(label).whiteSpace).toBe('normal')
        expect(getComputedStyle(label).overflowWrap).toBe('anywhere')
        await act(async () => fireEvent.click(label))
        expect(options.onSwapWithInjured).toHaveBeenLastCalledWith(healthyIr, candidate)
    }
    expect(options.onSwapWithInjured).toHaveBeenCalledTimes(2)
    expect(options.onDrop).not.toHaveBeenCalled()
})

it('hides the swap when the active roster has room', async () => {
    await act(async () => { screen = render(React.createElement(IRResolutionModal, props({ rosterSize: 2 }))) })
    expect(swapLabels()).toHaveLength(0)
})

it('hides the swap when no injured active player is available', async () => {
    const healthy = rosterPlayer({ id: 'healthy' })
    healthy.players = { ...healthy.players, display_name: 'Healthy Guard', injury_status: null }
    await act(async () => { screen = render(React.createElement(IRResolutionModal, props({ activeRoster: [healthy] }))) })
    expect(swapLabels()).toHaveLength(0)
})

it('hides the swap when the injured player is reserved', async () => {
    const reserved = { ...injured, assetLocks: [{ assetKind: 'player' as const, assetId: 'injured', sourceKind: 'trade' as const,
        sourceId: 'trade-1', reason: 'Locked by trade.' }] }
    await act(async () => { screen = render(React.createElement(IRResolutionModal, props({ activeRoster: [reserved] }))) })
    expect(swapLabels()).toHaveLength(0)
})

it('never offers a taxi swap', async () => {
    await act(async () => { screen = render(React.createElement(IRResolutionModal, props({ ineligibleIR: [taxi] }))) })
    expect(swapLabels()).toHaveLength(0)
})

it('does not activate or swap while the roster limit is unknown but still allows a drop', async () => {
    const activate = vi.fn(), swap = vi.fn()
    await act(async () => { screen = render(React.createElement(IRResolutionModal, props({ rosterSize: undefined, onActivate: activate, onSwapWithInjured: swap }))) })
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[aria-label="Activate Healthy Vet"]')]).toHaveLength(0)
    expect(activate).not.toHaveBeenCalled()
    expect(swapLabels()).toHaveLength(0)
    expect((screen.getByLabelText('Drop Healthy Vet') as HTMLButtonElement).disabled).toBe(false)
})

it('shows Swap with an injured player above Drop when tapping Activate at exact active capacity', async () => {
    const swap = vi.fn()
    const healthyActive = rosterPlayer({ id: 'healthy-active' })
    healthyActive.players = { ...healthyActive.players, display_name: 'Healthy Guard', injury_status: null }
    await act(async () => {
        screen = render(React.createElement(IRResolutionModal, props({
            activeRoster: [healthyActive, injured],
            rosterSize: 2,
            onSwapWithInjured: swap,
        })))
    })
    await act(async () => fireEvent.click(screen.baseElement.querySelector<HTMLElement>('[aria-label="Activate Healthy Vet"]')!))
    const sheet = findMock(screen.baseElement, 'Sheet')
    expect(sheet.props.title).toBe('Swap or drop to activate')
    const swapBtn = buttonsNamed(screen.baseElement, 'Swap to IR')[0]
    expect(swapBtn.getAttribute('aria-label')).toBe('Swap Healthy Vet with Injured Star')
    expect(buttonsNamed(screen.baseElement, 'Drop')).toHaveLength(2)
    await act(async () => fireEvent.click(swapBtn))
    expect(swap).toHaveBeenCalledExactlyOnceWith(healthyIr, injured)
})

it.each([
    ['offseason', { allowIR: false }],
    ['over IR cap', { irOverLimit: true }],
    ['no injured active player', { activeRoster: [(() => { const p = rosterPlayer({ id: 'h' }); p.players = { ...p.players, display_name: 'Healthy Guard', injury_status: null }; return p })()] }],
])('keeps Drop to activate sub-view when %s', async (_label, overrides) => {
    await act(async () => { screen = render(React.createElement(IRResolutionModal, props(overrides))) })
    await act(async () => fireEvent.click(screen.baseElement.querySelector<HTMLElement>('[aria-label="Activate Healthy Vet"]')!))
    const sheet = findMock(screen.baseElement, 'Sheet')
    expect(sheet.props.title).toBe('Drop to activate')
    expect(buttonsNamed(screen.baseElement, 'Swap to IR')).toHaveLength(0)
})
