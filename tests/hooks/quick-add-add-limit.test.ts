// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useQuickAdd } from '@/hooks/use-quick-add'
import type { MemberTransactionState } from '@/lib/league'
import { RequestError } from '@/lib/shared/errors'
import { memberTransactionState, playerRow, rosterPlayer } from '../helpers/fixtures'

const mocks = vi.hoisted(() => ({
    alert: vi.fn(),
    success: vi.fn(),
    confirm: vi.fn(),
    claim: vi.fn(),
    loadGate: vi.fn(),
    addOrRequestDrop: vi.fn(),
    dropAndAdd: vi.fn(),
    getRoster: vi.fn(),
    resolveIR: vi.fn(),
}))

vi.mock('@/lib/alert', () => ({ showAlert: mocks.alert, showSuccess: mocks.success, confirmAction: mocks.confirm }))
vi.mock('@/lib/roster', () => ({ dropAndAddFreeAgent: mocks.dropAndAdd, getRoster: mocks.getRoster }))
vi.mock('@/lib/roster-add-flow', () => ({
    addFreeAgentOrRequestDrop: mocks.addOrRequestDrop,
    loadRosterAddGate: mocks.loadGate,
    resolveRosterAddIRConflict: mocks.resolveIR,
}))


const player = playerRow()
const ownRosterPlayer = rosterPlayer()
const futureReset = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString()
const pastReset = new Date(Date.now() - 60 * 1000).toISOString()
const LIMIT_MESSAGE = 'Weekly add limit reached (3/3 adds used this week). Adds reset Mon, Nov 2 at 12:00 AM ET.'

const usedUp = (overrides: Partial<MemberTransactionState> = {}) =>
    memberTransactionState({
        weeklyAddLimit: 3, weeklyAddCount: 3, addLimitResetsAt: futureReset,
        addLimitMessage: LIMIT_MESSAGE, addLimitResetsLabel: 'Mon, Nov 2 at 12:00 AM ET', ...overrides,
    })

type Latest = ReturnType<typeof useQuickAdd>
let renderer: RenderResult | null = null

async function mount(transactionState: MemberTransactionState | null, options: Partial<Parameters<typeof useQuickAdd>[0]> = {}) {
    const onChanged = vi.fn()
    let latest!: Latest
    const Probe = () => {
        latest = useQuickAdd({ memberId: 'member-a', leagueId: 'league-a', onChanged, transactionState, onClaimInstead: mocks.claim, limits: { rosterSize: 20, irSlots: 2, taxiSlots: 0 }, ...options })
        return null
    }
    await act(async () => { renderer = render(React.createElement(Probe)) })
    return { get latest() { return latest }, onChanged }
}

beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
})

afterEach(async () => {
    if (renderer) await act(async () => { renderer?.unmount() })
    renderer = null
})

describe('useQuickAdd weekly add limit', () => {
    it('explains a used-up week before calling the server and exposes the reason for rendering', async () => {
        const probe = await mount(usedUp())
        expect(probe.latest.addBlockedReason).toBe(LIMIT_MESSAGE)
        await act(async () => { await probe.latest.handleAdd(player) })

        expect(mocks.loadGate).not.toHaveBeenCalled()
        expect(mocks.addOrRequestDrop).not.toHaveBeenCalled()
        expect(mocks.alert).toHaveBeenCalledTimes(1)
        expect(mocks.alert.mock.calls[0][0]).toBe('Weekly add limit reached')
        expect(mocks.alert.mock.calls[0][1]).toBe(probe.latest.addBlockedReason)
        expect(probe.onChanged).toHaveBeenCalled()
    })

    it('proceeds once the reported week has ended, even if the cached count is full', async () => {
        mocks.loadGate.mockResolvedValue({ roster: [], ineligible: [] })
        const probe = await mount(usedUp({ addLimitResetsAt: pastReset }))
        expect(probe.latest.addBlockedReason).toBeNull()
        await act(async () => { await probe.latest.handleAdd(player) })

        expect(mocks.claim).toHaveBeenCalledExactlyOnceWith(player)
        expect(mocks.addOrRequestDrop).not.toHaveBeenCalled()
        expect(mocks.success).not.toHaveBeenCalled()
    })

    it('runs the IR gate before a claim and hands off once IR is clear', async () => {
        const onClaimInstead = vi.fn()
        mocks.loadGate.mockResolvedValue({ roster: [ownRosterPlayer], ineligible: [ownRosterPlayer] })
        const probe = await mount(memberTransactionState(), { onClaimInstead })
        await act(async () => { await probe.latest.handleClaim(player) })
        expect(probe.latest.irModal).toMatchObject({ action: 'claim', pendingPlayer: player })
        expect(onClaimInstead).not.toHaveBeenCalled()

        mocks.loadGate.mockResolvedValue({ roster: [ownRosterPlayer], ineligible: [] })
        await act(async () => { probe.latest.setIrModal(null); await probe.latest.handleClaim(player) })
        expect(onClaimInstead).toHaveBeenCalledWith(player)
    })

    it('does nothing special for unlimited leagues', async () => {
        mocks.loadGate.mockResolvedValue({ roster: [], ineligible: [] })
        const probe = await mount(memberTransactionState({ weeklyAddLimit: null, weeklyAddCount: 40 }))
        expect(probe.latest.addBlockedReason).toBeNull()
        await act(async () => { await probe.latest.handleAdd(player) })

        expect(mocks.claim).toHaveBeenCalledExactlyOnceWith(player)
    })
})


describe('useQuickAdd IR recovery errors', () => {
    it.each(['activate', 'drop-and-activate'] as const)('shows %s rejection and preserves the pending pickup for retry', async (action) => {
        const irPlayer = rosterPlayer({ id: 'roster-ir', is_on_ir: true, players: { ...ownRosterPlayer.players, id: 'player-ir' } })
        mocks.loadGate.mockResolvedValue({ roster: [irPlayer, ownRosterPlayer], ineligible: [irPlayer] })
        mocks.resolveIR.mockRejectedValueOnce(new RequestError('Roster moves are only allowed during a draft or active/playoff season.', { code: 'P0001' }))
        mocks.getRoster.mockResolvedValue([irPlayer, ownRosterPlayer])
        const probe = await mount(null, { limits: { rosterSize: 1, irSlots: 1, taxiSlots: 0 } })
        await act(async () => { await probe.latest.handleAdd(player) })
        const pending = probe.latest.irModal
        const activate = () => action === 'activate'
            ? probe.latest.handleIRActivate(irPlayer)
            : probe.latest.handleDropAndIRActivate(ownRosterPlayer, irPlayer)
        await act(async () => { await activate() })
        expect(mocks.alert).toHaveBeenLastCalledWith('Error', 'Roster moves are only allowed during a draft or active/playoff season.')
        expect(probe.latest.irModal).toEqual(pending)
        expect(mocks.addOrRequestDrop).not.toHaveBeenCalled()
        expect(probe.onChanged).not.toHaveBeenCalled()

        mocks.resolveIR.mockResolvedValueOnce({ status: 'resolved', roster: [ownRosterPlayer], remaining: [] })
        await act(async () => { await activate() })
        expect(probe.latest.irModal).toBeNull()
        expect(mocks.claim).toHaveBeenCalledExactlyOnceWith(player)
        expect(mocks.addOrRequestDrop).not.toHaveBeenCalled()
        expect(probe.onChanged).not.toHaveBeenCalled()
    })

    it.each(['did', 'did not'] as const)('never reoffers a drop-and-activate whose result is unknown when the roster %s load again', async outcome => {
        const irPlayer = rosterPlayer({ id: 'roster-ir', is_on_ir: true, players: { ...ownRosterPlayer.players, id: 'player-ir' } })
        mocks.loadGate.mockResolvedValueOnce({ roster: [irPlayer, ownRosterPlayer], ineligible: [irPlayer] })
        mocks.resolveIR.mockRejectedValueOnce(new Error('Failed to fetch'))
        mocks.getRoster.mockResolvedValue([irPlayer, ownRosterPlayer])
        const probe = await mount(null, { limits: { rosterSize: 1, irSlots: 1, taxiSlots: 0 } })
        await act(async () => { await probe.latest.handleAdd(player) })
        if (outcome === 'did') mocks.loadGate.mockResolvedValueOnce({ roster: [rosterPlayer({ id: 'roster-ir' })], ineligible: [] })
        else mocks.loadGate.mockRejectedValueOnce(new Error('Failed to fetch'))
        await act(async () => { await probe.latest.handleDropAndIRActivate(ownRosterPlayer, irPlayer) })

        expect(probe.latest.irModal).toBeNull()
        if (outcome === 'did') {
            expect(mocks.claim).toHaveBeenCalledExactlyOnceWith(player)
            expect(mocks.alert).not.toHaveBeenCalled()
        } else {
            expect(mocks.claim).not.toHaveBeenCalled()
            expect(mocks.alert).toHaveBeenCalledExactlyOnceWith('Check your roster', 'Failed to fetch')
            expect(probe.onChanged).toHaveBeenCalledOnce()
        }
    })
})


describe('useQuickAdd roster gate errors', () => {
    it.each(['add', 'claim'] as const)('explains a failed %s roster read and permits retry', async (action) => {
        const onClaimInstead = vi.fn()
        const probe = await mount(null, { onClaimInstead })
        mocks.loadGate.mockRejectedValueOnce(new Error('Roster fetch failed'))
        const run = () => action === 'add' ? probe.latest.handleAdd(player) : probe.latest.handleClaim(player)
        await act(async () => { await run() })
        expect(mocks.alert).toHaveBeenLastCalledWith('Error', 'Roster fetch failed')
        expect(mocks.dropAndAdd).not.toHaveBeenCalled()
        expect(onClaimInstead).not.toHaveBeenCalled()
        expect(probe.latest.irModal).toBeNull()
        mocks.loadGate.mockResolvedValueOnce({ roster: [ownRosterPlayer], ineligible: [] })
        await act(async () => { await run() })
        expect(onClaimInstead).toHaveBeenCalledExactlyOnceWith(player)
        expect(mocks.addOrRequestDrop).not.toHaveBeenCalled()
    })
})

it.each(['taxi', 'ir'] as const)('opens a claim with the selected drop and freed %s destination', async destination => {
    const drop = rosterPlayer({ id: 'inactive-drop', is_on_taxi: destination === 'taxi', is_on_ir: destination === 'ir' })
    drop.players = { ...drop.players, id: 'inactive-player', years_exp: 0, career_regular_season_games: 0, injury_status: 'Out' }
    const incoming = { ...player, years_exp: 0, career_regular_season_games: 0, injury_status: 'Out' }
    mocks.loadGate.mockResolvedValue({ roster: [ownRosterPlayer, drop], ineligible: [], taxiExitIds: new Set() })
    mocks.dropAndAdd.mockResolvedValue(undefined)
    const probe = await mount(null, { limits: { rosterSize: 1, irSlots: 1, taxiSlots: 1 } })
    await act(async () => probe.latest.setDropPickerPlayer(incoming))
    await act(async () => probe.latest.handleDropAndAdd(drop, destination))
    expect(mocks.claim).toHaveBeenCalledExactlyOnceWith(incoming, { dropPlayerId: 'inactive-player', destination })
    expect(mocks.dropAndAdd).not.toHaveBeenCalled()
    expect(probe.latest.dropPickerPlayer).toBeNull()
    expect(probe.onChanged).not.toHaveBeenCalled()
})
