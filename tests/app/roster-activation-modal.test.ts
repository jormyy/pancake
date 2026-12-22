import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { ActivationOverflowModal } from '@/components/ActivationOverflowModal'
import type { LineupPlayer } from '@/lib/lineup'

vi.mock('react-native', () => ({ Image: 'Image', Platform: { OS: 'ios' }, View: 'View', Text: 'Text', StyleSheet: { create: (value: unknown) => value } }))
vi.mock('@/lib/roster', () => ({ isIREligible: (status?: string | null) => status === 'Out' || status === 'IR' }))
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => null }))
vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))
vi.mock('@/components/player/PlayerRowContent', () => ({ PlayerRowContent: 'PlayerRowContent' }))
vi.mock('@/components/ui/SectionBand', () => ({ SectionBand: 'SectionBand' }))
vi.mock('@/components/ui/Button', () => ({ Button: 'Button' }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: 'Sheet' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let screen: ReactTestRenderer
const player: LineupPlayer = { rosterPlayerId: 'active', playerId: 'player', displayName: 'Active', position: 'PG', eligiblePositions: ['PG'], nbaTeam: 'BOS', injuryStatus: 'Out', nbaId: null }
const healthyPlayer: LineupPlayer = { rosterPlayerId: 'healthy', playerId: 'player-2', displayName: 'Healthy', position: 'SG', eligiblePositions: ['SG'], nbaTeam: 'LAL', injuryStatus: null, nbaId: null }
afterEach(async () => { await act(async () => screen?.unmount()) })

it.each([0, 1, 2])('offers Move to IR only if one of %s slots remains for taxi activation', async irSlots => {
    const props = { pending: { rosterPlayerId: 'reserve', source: 'taxi' as const },
        myLineup: { starters: [], bench: [player], ir: [player], taxi: [] }, saving: false,
        irSlots, onDrop: vi.fn(), onMoveToIR: vi.fn(), onCancel: vi.fn() }
    await act(async () => { screen = create(React.createElement(ActivationOverflowModal, props)) })
    const buttons = screen.root.findAllByType('Button' as React.ElementType)
    expect(buttons.filter(button => button.props.title === 'Move to IR')).toHaveLength(irSlots > 1 ? 1 : 0)
    expect(buttons.filter(button => button.props.title === 'Drop')).toHaveLength(1)
})

it.each([1, 2])('promotes Out/IR players into a top Swap with an injured player section with preserved accessibilityLabel when %s IR slots are full', async irSlots => {
    const onMoveToIR = vi.fn()
    await act(async () => { screen = create(React.createElement(ActivationOverflowModal, {
        pending: { rosterPlayerId: 'reserve', source: 'ir' },
        myLineup: { starters: [], bench: [healthyPlayer, player], ir: Array(irSlots).fill(player), taxi: [] },
        saving: false, irSlots, rosterSize: 2, reserveName: 'Alex Caruso', onMoveToIR, onDrop: vi.fn(), onCancel: vi.fn(),
    })) })
    const sheet = screen.root.findByType('Sheet' as React.ElementType)
    expect(sheet.props.title).toBe('Active roster full')
    const bands = screen.root.findAllByType('SectionBand' as React.ElementType).map(b => b.props.label)
    expect(bands).toEqual(['Swap with an injured player', 'Or drop a player'])
    const button = screen.root.findByProps({ title: 'Swap to IR' })
    expect(button.props.accessibilityLabel).toBe('Move Active to IR')
    await act(async () => button.props.onPress())
    expect(onMoveToIR).toHaveBeenCalledExactlyOnceWith('active')
})

it('hides IR swaps during offseason even when activation frees an IR place', async () => {
    await act(async () => { screen = create(React.createElement(ActivationOverflowModal, {
        pending: { rosterPlayerId: 'reserve', source: 'ir' },
        myLineup: { starters: [], bench: [player], ir: [player], taxi: [] },
        saving: false, irSlots: 1, allowIR: false, onMoveToIR: vi.fn(), onDrop: vi.fn(), onCancel: vi.fn(),
    })) })
    expect(screen.root.findAllByProps({ title: 'Swap to IR' })).toHaveLength(0)
    expect(screen.root.findAllByProps({ title: 'Drop' })).toHaveLength(1)
})

it('hides IR swaps when active roster exceeds rosterSize', async () => {
    await act(async () => { screen = create(React.createElement(ActivationOverflowModal, {
        pending: { rosterPlayerId: 'reserve', source: 'ir' },
        myLineup: { starters: [], bench: [healthyPlayer, player], ir: [player], taxi: [] },
        saving: false, irSlots: 1, rosterSize: 1, onMoveToIR: vi.fn(), onDrop: vi.fn(), onCancel: vi.fn(),
    })) })
    expect(screen.root.findAllByProps({ title: 'Swap to IR' })).toHaveLength(0)
    expect(screen.root.findAllByType('SectionBand' as React.ElementType)).toHaveLength(0)
    expect(screen.root.findAllByProps({ title: 'Drop' })).toHaveLength(2)
})

it('disables both Swap to IR and Drop on asset-locked rows', async () => {
    const lockedInjured: LineupPlayer = {
        ...player,
        assetLocks: [{ assetKind: 'player', assetId: 'active', sourceKind: 'trade', sourceId: 't1', reason: 'Locked by trade.' }],
    }
    await act(async () => { screen = create(React.createElement(ActivationOverflowModal, {
        pending: { rosterPlayerId: 'reserve', source: 'ir' },
        myLineup: { starters: [], bench: [lockedInjured, healthyPlayer], ir: [player], taxi: [] },
        saving: false, irSlots: 1, rosterSize: 2, onMoveToIR: vi.fn(), onDrop: vi.fn(), onCancel: vi.fn(),
    })) })
    const swapBtn = screen.root.findByProps({ accessibilityLabel: 'Move Active to IR' })
    expect(swapBtn.props.disabled).toBe(true)
    expect(swapBtn.props.accessibilityHint).toContain('pending trade')
    const dropLockedBtn = screen.root.findByProps({ accessibilityLabel: 'Drop Active' })
    expect(dropLockedBtn.props.disabled).toBe(true)
    const dropOpenBtn = screen.root.findByProps({ accessibilityLabel: 'Drop Healthy' })
    expect(dropOpenBtn.props.disabled).toBe(false)
})
