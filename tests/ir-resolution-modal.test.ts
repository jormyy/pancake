// @vitest-environment happy-dom
import React from 'react'
import { findByLabel } from '@/tests/helpers/dom-tree'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { FeedbackProvider } from '@/components/ui/feedback'
import { IRResolutionModal } from '@/components/IRResolutionModal'
import { QuickAddModals } from '@/components/QuickAddModals'
import { useQuickAdd } from '@/hooks/use-quick-add'
import { rosterPlayer } from './helpers/fixtures'

const pickup = vi.hoisted(() => ({ load: vi.fn(), drop: vi.fn(), roster: vi.fn() }))
vi.mock('@/lib/roster', () => ({ dropForResolution: pickup.drop, getRoster: pickup.roster }))
vi.mock('@/lib/roster-add-flow', () => ({ loadRosterAddGate: pickup.load }))
vi.mock('@/hooks/use-roster-hold-check', () => ({ useRosterHoldCheck: () => ({ conflicts: [] }) }))
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => null }))

const modal = (props: React.ComponentProps<typeof IRResolutionModal>) => React.createElement(
    FeedbackProvider, null, React.createElement(IRResolutionModal, props),
)

it('returns to the remaining IR player after the first full-roster activation', async () => {
    const player = rosterPlayer().players
    const a = rosterPlayer({ id: 'ir-a', is_on_ir: true, players: { ...player, id: 'a', display_name: 'IR A' } })
    const b = rosterPlayer({ id: 'ir-b', is_on_ir: true, players: { ...player, id: 'b', display_name: 'IR B' } })
    const drop1 = rosterPlayer({ id: 'drop-1', players: { ...player, display_name: 'Drop One' } })
    const drop2 = rosterPlayer({ id: 'drop-2', players: { ...player, display_name: 'Drop Two' } })
    const onDropAndActivate = vi.fn().mockResolvedValue(undefined)
    const props = { visible: true, ineligibleIR: [a, b], activeRoster: [drop1, drop2], rosterSize: 2,
        pendingPlayerName: 'Pickup', onActivate: vi.fn(), onDropAndActivate, onCancel: vi.fn() }
    let r!: RenderResult
    await act(async () => { r = render(modal(props)) })
    const press = async (name: string) => {
        const button = findByLabel(r.baseElement, name)
        await act(async () => { await fireEvent.click(button) })
    }
    try {
        await press('Activate IR A')
        await press('Drop Drop One')
        expect(onDropAndActivate).not.toHaveBeenCalled()
        expect(r.baseElement.textContent).toContain('Drop Drop One to activate IR A?')
        expect(r.baseElement.textContent).toContain('waivers')
        await press('Cancel')
        expect(onDropAndActivate).not.toHaveBeenCalled()
        await press('Drop Drop One')
        await press('Drop')
        expect(onDropAndActivate).toHaveBeenCalledOnce()
        expect(onDropAndActivate).toHaveBeenLastCalledWith(drop1, a)
        await act(async () => { r.rerender(modal({ ...props,
            ineligibleIR: [b], activeRoster: [{ ...a, is_on_ir: false }, drop2] })) })
        expect([...r.baseElement.querySelectorAll<HTMLElement>('[aria-label="Drop Drop Two"]')]).toHaveLength(0)
        await press('Activate IR B')
        await press('Drop Drop Two')
        await press('Drop')
        expect(onDropAndActivate).toHaveBeenLastCalledWith(drop2, b)
    } finally { await act(async () => { r.unmount() }) }
})

it.each(['another player', 'a free spot', 'a new pickup', 'a closed sheet'])('drops on a confirmed activation only while its roster stands, after %s', async change => {
    const reserve = rosterPlayer({ id: 'ir', is_on_ir: true })
    const active = rosterPlayer({ id: 'active', players: { ...reserve.players, id: 'b', display_name: 'Player B' } })
    const props = { visible: true, ineligibleIR: [reserve], activeRoster: [active], rosterSize: 1,
        pendingPlayerName: 'Pickup', onActivate: vi.fn(), onDropAndActivate: vi.fn(), onCancel: vi.fn() }
    const screen = render(modal(props))
    try {
        fireEvent.click(screen.getByLabelText('Activate Player A'))
        fireEvent.click(screen.getByLabelText('Drop Player B'))
        expect(props.onDropAndActivate).not.toHaveBeenCalled()
        screen.rerender(modal({ ...props,
            visible: change !== 'a closed sheet',
            pendingPlayerName: change === 'a new pickup' ? 'New pickup' : 'Pickup',
            rosterSize: change === 'a free spot' ? 2 : 1,
            activeRoster: change === 'another player' ? [{ ...active, players: { ...active.players, id: 'c' } }] : [active],
        }))
        await act(async () => { fireEvent.click(screen.getByLabelText('Drop')) })
        if (change === 'another player' || change === 'a free spot') expect(props.onDropAndActivate).not.toHaveBeenCalled()
        else expect(props.onDropAndActivate).toHaveBeenCalledExactlyOnceWith(active, reserve)
        expect(props.onActivate).not.toHaveBeenCalled()
    } finally { screen.unmount() }
})

it('sends a confirmed Drop once and leaves a different pickup with the same name where it is', async () => {
    const reserve = rosterPlayer({ is_on_ir: true })
    pickup.load.mockResolvedValue({ roster: [reserve], ineligible: [reserve] })
    pickup.roster.mockResolvedValue([reserve])
    const limits = { rosterSize: 2, irSlots: 1, taxiSlots: 0 }
    let quickAdd!: ReturnType<typeof useQuickAdd>
    function Probe() {
        quickAdd = useQuickAdd({ memberId: 'member', leagueId: 'league', limits, onChanged: vi.fn() })
        return React.createElement(QuickAddModals, { quickAdd, memberId: 'member', limits })
    }
    const screen = render(React.createElement(FeedbackProvider, null, React.createElement(Probe)))
    try {
        await act(async () => quickAdd.handleClaim({ id: 'first', display_name: 'Pickup' }))
        fireEvent.click(screen.getByLabelText('Drop Player A'))
        await act(async () => quickAdd.handleClaim({ id: 'second', display_name: 'Pickup' }))
        await act(async () => { fireEvent.click(screen.getByLabelText('Drop')) })
        expect(pickup.drop).toHaveBeenCalledExactlyOnceWith('member', 'league', reserve)
        expect(pickup.load).toHaveBeenCalledTimes(2)
        expect(quickAdd.irModal?.pendingPlayer.id).toBe('second')
    } finally { screen.unmount() }
})
