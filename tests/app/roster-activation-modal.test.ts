// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { afterEach, expect, it, vi } from 'vitest'
import { ActivationOverflowModal } from '@/components/ActivationOverflowModal'
import type { LineupPlayer } from '@/lib/lineup'

vi.mock('@/lib/roster', () => ({ isIREligible: (status?: string | null) => status === 'Out' || status === 'IR' }))
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => null }))
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/player/PlayerRowContent', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PlayerRowContent: mockHost('PlayerRowContent') }) })
vi.mock('@/components/ui/SectionBand', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ SectionBand: mockHost('SectionBand') }) })
vi.mock('@/components/ui/Button', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })
let screen: RenderResult
const player: LineupPlayer = { rosterPlayerId: 'active', playerId: 'player', displayName: 'Active', position: 'PG', eligiblePositions: ['PG'], nbaTeam: 'BOS', injuryStatus: 'Out', nbaId: null }
const healthyPlayer: LineupPlayer = { rosterPlayerId: 'healthy', playerId: 'player-2', displayName: 'Healthy', position: 'SG', eligiblePositions: ['SG'], nbaTeam: 'LAL', injuryStatus: null, nbaId: null }
afterEach(async () => { await act(async () => screen?.unmount()) })

it.each([0, 1, 2])('offers Move to IR only if one of %s slots remains for taxi activation', async irSlots => {
    const props = { pending: { rosterPlayerId: 'reserve', source: 'taxi' as const },
        myLineup: { starters: [], bench: [player], ir: [player], taxi: [] }, saving: false,
        irSlots, onDrop: vi.fn(), onMoveToIR: vi.fn(), onCancel: vi.fn() }
    await act(async () => { screen = render(React.createElement(ActivationOverflowModal, props)) })
    const buttons = findAllMocks(screen.baseElement, 'Button')
    expect(buttons.filter(button => button.props.title === 'Move to IR')).toHaveLength(irSlots > 1 ? 1 : 0)
    expect(buttons.filter(button => button.props.title === 'Drop')).toHaveLength(1)
})

it.each([1, 2])('promotes Out/IR players into a top Swap with an injured player section with preserved accessibilityLabel when %s IR slots are full', async irSlots => {
    const onMoveToIR = vi.fn()
    await act(async () => { screen = render(React.createElement(ActivationOverflowModal, {
        pending: { rosterPlayerId: 'reserve', source: 'ir' },
        myLineup: { starters: [], bench: [healthyPlayer, player], ir: Array(irSlots).fill(player), taxi: [] },
        saving: false, irSlots, rosterSize: 2, reserveName: 'Alex Caruso', onMoveToIR, onDrop: vi.fn(), onCancel: vi.fn(),
    })) })
    const sheet = findMock(screen.baseElement, 'Sheet')
    expect(sheet.props.title).toBe('Active roster full')
    const bands = findAllMocks(screen.baseElement, 'SectionBand').map(b => b.props.label)
    expect(bands).toEqual(['Swap with an injured player', 'Or drop a player'])
    const button = screen.baseElement.querySelector<HTMLElement>('[title="Swap to IR"]')!
    expect(button.getAttribute('aria-label')).toBe('Move Active to IR')
    await act(async () => fireEvent.click(button))
    expect(onMoveToIR).toHaveBeenCalledExactlyOnceWith('active')
})

it('hides IR swaps during offseason even when activation frees an IR place', async () => {
    await act(async () => { screen = render(React.createElement(ActivationOverflowModal, {
        pending: { rosterPlayerId: 'reserve', source: 'ir' },
        myLineup: { starters: [], bench: [player], ir: [player], taxi: [] },
        saving: false, irSlots: 1, allowIR: false, onMoveToIR: vi.fn(), onDrop: vi.fn(), onCancel: vi.fn(),
    })) })
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[title="Swap to IR"]')]).toHaveLength(0)
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[title="Drop"]')]).toHaveLength(1)
})

it('hides IR swaps when active roster exceeds rosterSize', async () => {
    await act(async () => { screen = render(React.createElement(ActivationOverflowModal, {
        pending: { rosterPlayerId: 'reserve', source: 'ir' },
        myLineup: { starters: [], bench: [healthyPlayer, player], ir: [player], taxi: [] },
        saving: false, irSlots: 1, rosterSize: 1, onMoveToIR: vi.fn(), onDrop: vi.fn(), onCancel: vi.fn(),
    })) })
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[title="Swap to IR"]')]).toHaveLength(0)
    expect(findAllMocks(screen.baseElement, 'SectionBand')).toHaveLength(0)
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[title="Drop"]')]).toHaveLength(2)
})

it('disables both Swap to IR and Drop on asset-locked rows', async () => {
    const lockedInjured: LineupPlayer = {
        ...player,
        assetLocks: [{ assetKind: 'player', assetId: 'active', sourceKind: 'trade', sourceId: 't1', reason: 'Locked by trade.' }],
    }
    await act(async () => { screen = render(React.createElement(ActivationOverflowModal, {
        pending: { rosterPlayerId: 'reserve', source: 'ir' },
        myLineup: { starters: [], bench: [lockedInjured, healthyPlayer], ir: [player], taxi: [] },
        saving: false, irSlots: 1, rosterSize: 2, onMoveToIR: vi.fn(), onDrop: vi.fn(), onCancel: vi.fn(),
    })) })
    const swapBtn = screen.baseElement.querySelector<HTMLElement>('[aria-label="Move Active to IR"]')!
    expect((swapBtn as HTMLButtonElement).disabled).toBe(true)
    expect(swapBtn.getAttribute('aria-description')).toContain('pending trade')
    const dropLockedBtn = screen.baseElement.querySelector<HTMLElement>('[aria-label="Drop Active"]')!
    expect((dropLockedBtn as HTMLButtonElement).disabled).toBe(true)
    const dropOpenBtn = screen.baseElement.querySelector<HTMLElement>('[aria-label="Drop Healthy"]')!
    expect((dropOpenBtn as HTMLButtonElement).disabled).toBe(false)
})
