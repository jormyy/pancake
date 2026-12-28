// @vitest-environment happy-dom
import './helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult, fireEvent } from '@testing-library/react'
import { findAllByLabel, findByLabel, hostParent, press, textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks, type MockElement } from '@/tests/helpers/mock-host'
import { describe, expect, it, vi } from 'vitest'
import { LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import { RosterPlayerItem, TaxiPlayerItem } from '@/components/roster/RosterItems'
import type { RosterPlayer } from '@/lib/roster'

vi.mock('@/lib/format', () => ({ formatAvgPoints: String, formatPoints: String, formatStat: String, playerHeadshotUrl: () => null }))
vi.mock('@/lib/players', () => ({ getEligiblePositions: () => ['PG'] }))
vi.mock('@/lib/roster', () => ({ isIREligible: () => true }))
vi.mock('@/lib/trades', () => ({}))
vi.mock('@/lib/waivers', () => ({}))

const item: RosterPlayer = {
    id: 'roster-player', is_on_ir: false, is_on_taxi: false, acquired_via: 'draft',
    players: {
        id: 'player', display_name: 'Test Player', nba_team: 'LAL', position: 'PG',
        eligible_positions: ['PG'], injury_status: 'Out', nba_id: null, nba_draft_number: 1, years_exp: 0,
    },
}

describe('RosterPlayerItem actions', () => {
    it('keeps row navigation and roster actions as named sibling controls', async () => {
        const onClick = vi.fn()
        const onToggleIR = vi.fn()
        let renderer!: RenderResult
        await act(async () => {
            renderer = render(React.createElement(RosterPlayerItem, {
                item, slotType: 'BE', togglingId: null, taxiingId: null, droppingId: null,
                onClick, onLongPress: vi.fn(), onToggleIR,
            }))
        })
        const open = findByLabel(renderer.baseElement, 'Open Test Player')
        const ir = findByLabel(renderer.baseElement, 'Move Test Player to IR')
        expect(findAllByLabel(renderer.baseElement, 'Move Test Player to taxi')).toHaveLength(0)

        expect(open.parentElement).not.toBe(ir.parentElement)
        await act(async () => { await press(ir) })
        expect(onToggleIR).toHaveBeenCalledWith(item)
        expect(onClick).not.toHaveBeenCalled()
        await act(async () => { await press(open) })
        expect(onClick).toHaveBeenCalledOnce()
        await act(async () => { renderer.unmount() })
    })

    it('keeps taxi navigation and activation as named sibling controls', async () => {
        const onClick = vi.fn()
        const onToggleTaxi = vi.fn()
        let renderer!: RenderResult
        await act(async () => {
            renderer = render(React.createElement(TaxiPlayerItem, {
                item: { ...item, is_on_taxi: true }, taxiingId: null, onClick, onToggleTaxi,
            }))
        })
        const open = findByLabel(renderer.baseElement, 'Open Test Player')
        const activate = findByLabel(renderer.baseElement, 'Activate Test Player')
        expect(hostParent(open)).toBe(hostParent(activate))
        await act(async () => { await press(activate) })
        expect(onToggleTaxi).toHaveBeenCalledOnce()
        expect(onClick).not.toHaveBeenCalled()
        await act(async () => { await press(open) })
        expect(onClick).toHaveBeenCalledOnce()
        await act(async () => { renderer.unmount() })
    })
})

it('hides Move to IR during offseason and preserves Activate from IR', async () => {
    let renderer!: RenderResult
    const props = { item, slotType: 'BE', togglingId: null, taxiingId: null, droppingId: null,
        allowIR: false, onClick: vi.fn(), onLongPress: vi.fn(), onToggleIR: vi.fn() }
    await act(async () => { renderer = render(React.createElement(RosterPlayerItem, props)) })
    expect(findAllByLabel(renderer.baseElement, 'Move Test Player to IR')).toHaveLength(0)
    await act(async () => renderer.rerender(React.createElement(RosterPlayerItem, { ...props, item: { ...item, is_on_ir: true } })))
    expect(findAllByLabel(renderer.baseElement, 'Activate Test Player').length).toBeGreaterThan(0)
    await act(async () => renderer.unmount())
})

it('keeps player navigation and disables changes while a pending trade reserves the player', async () => {
    const lockedItem: RosterPlayer = { ...item, assetLocks: [{ assetKind: 'player' as const, assetId: 'player', sourceKind: 'trade' as const, sourceId: 'trade-id', reason: 'Cancel trade trade-id first.' }] }
    let renderer!: RenderResult
    await act(async () => {
        renderer = render(React.createElement(RosterPlayerItem, {
            item: lockedItem, slotType: 'BE', togglingId: null, taxiingId: null, droppingId: null,
            onClick: vi.fn(), onLongPress: vi.fn(), onToggleIR: vi.fn(),
        }))
    })
    expect((findByLabel(renderer.baseElement, 'Move Test Player to IR') as HTMLButtonElement).disabled).toBe(true)
    // A locked row offers no long press. PressButton is a mock here, so read the props the row gave it.
    expect((findByLabel(renderer.baseElement, 'Open Test Player') as MockElement).props.onLongPress).toBeUndefined()
    expect(findAllByLabel(renderer.baseElement, 'Locked by a pending trade').length).toBeGreaterThan(0)
    await act(async () => { renderer.unmount() })
})

it('shows one icon for several reservations and explains taps and long presses', async () => {
    const { showAlert } = await import('@/lib/alert')
    let renderer!: RenderResult
    await act(async () => {
        renderer = render(React.createElement(LockedAssetNotice, {
            locks: ['trade-id', 'another-trade'].map(sourceId => ({ assetKind: 'pick' as const, assetId: 'pick', sourceKind: 'trade' as const, sourceId, reason: 'Cancel this trade.' })),
        }))
    })
    const icon = renderer.baseElement.querySelector<HTMLElement>('button')!
    expect(findAllMocks(renderer.baseElement, 'MaterialIcons')).toHaveLength(1)
    expect(textHosts(renderer.baseElement)).toHaveLength(0)
    // The icon stops its taps and holds from reaching the row around it.
    const escaped: string[] = []
    const record = (event: Event) => { escaped.push(event.type) }
    for (const type of ['click', 'pointerdown']) document.body.addEventListener(type, record)
    try {
        await act(async () => { fireEvent.click(icon) })
        vi.useFakeTimers()
        try {
            // A hold explains the lock too, and the click that ends it neither presses the row nor explains twice.
            await act(async () => { fireEvent.pointerDown(icon); vi.advanceTimersByTime(500) })
            await act(async () => { fireEvent.pointerUp(icon); fireEvent.click(icon) })
        } finally {
            vi.useRealTimers()
        }
    } finally {
        for (const type of ['click', 'pointerdown']) document.body.removeEventListener(type, record)
    }
    await act(async () => { await Promise.resolve() })
    expect(escaped).toEqual([])
    expect(showAlert).toHaveBeenLastCalledWith('', 'Locked by a pending trade', 'info')
    await act(async () => { renderer.unmount() })
})

vi.mock('@/lib/alert', () => ({ showAlert: vi.fn() }))
