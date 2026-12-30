// @vitest-environment happy-dom
import { navigation } from './helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findAllByTestId, findAllByLabel, findByLabel, press } from '@/tests/helpers/dom-tree'
import { afterEach, expect, it, vi } from 'vitest'
import { RosterClaimItem } from '@/components/roster/RosterItems'
import { type WaiverClaim } from '@/lib/waivers'
import { tradePlayerDetailRoute } from '@/components/player/navigation'
import { instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/ui/TextField', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/ui/TextField')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, TextField: spyComponent('TextField', original.TextField) }
})
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))

const claim: WaiverClaim = {
    id: 'claim', playerId: 'player', playerName: 'Player A', playerNbaId: null,
    dropPlayerId: null, dropPlayerName: null, dropPlayerNbaId: null, status: 'pending',
    submittedAt: '2026-10-08T00:00:00Z', processDate: '2026-10-11', priorityAtSubmission: 3,
    bidAmount: 10, claimOrder: 1, failureReason: null, clearsAt: '2026-10-10T12:00:00Z',
}
let renderer: RenderResult | undefined
afterEach(async () => { if (renderer) await act(async () => { renderer?.unmount() }); vi.useRealTimers() })

it('shows the scheduled run without repeated priority or order and preserves claim edits', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-08T12:00:00Z'))
    const onCancel = vi.fn(), onReorder = vi.fn(), onEditBid = vi.fn()
    await act(async () => { renderer = render(React.createElement(RosterClaimItem, { claim, cancellingId: null, waiverMode: 'faab', onCancel, onReorder, onEditBid })) })
    const text = renderer!.baseElement.textContent
    expect(text).toContain('Processes Sun, Oct 11 · 12:00 AM PT')
    expect(text).toContain('Bid $10')
    expect(text).not.toContain('Order ')
    expect(text).not.toContain('Waiver priority')
    await act(async () => { press(findByLabel(renderer!.baseElement, 'Move Player A claim up')) })
    await act(async () => { press(findByLabel(renderer!.baseElement, 'Move Player A claim down')) })
    await act(async () => { press(findByLabel(renderer!.baseElement, 'Save bid for Player A')) })
    await act(async () => { press(findByLabel(renderer!.baseElement, 'Cancel claim for Player A')) })
    expect(onReorder.mock.calls).toEqual([['claim', 'up'], ['claim', 'down']])
    expect(onEditBid).toHaveBeenCalledWith(claim, 10)
    expect(onCancel).toHaveBeenCalledWith('claim')
})

it.each([['succeeded', 'Succeeded'], ['failed_roster', 'Failed: roster full'], ['failed_priority', 'Failed: outbid']])('keeps the %s result text', async (status, expected) => {
    await act(async () => { renderer = render(React.createElement(RosterClaimItem, { claim: { ...claim, status }, cancellingId: null, onCancel: vi.fn(), onReorder: vi.fn(), onEditBid: vi.fn() })) })
    expect(renderer!.baseElement.textContent).toContain(expected)
    expect(findAllByLabel(renderer!.baseElement, 'Cancel claim for Player A')).toHaveLength(0)
})

it('keeps exact unfinished bid text after failure and releases a successful unchanged bid', async () => {
    vi.stubGlobal('window', new EventTarget())
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-08T12:00:00Z'))
    const { isPwaUpdateHeld } = await import('@/lib/pwa-update-guard')
    const onEditBid = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(true)
    try {
        await act(async () => { renderer = render(React.createElement(RosterClaimItem, { claim, cancellingId: null, waiverMode: 'faab', onCancel: vi.fn(), onReorder: vi.fn(), onEditBid })) })
        expect(isPwaUpdateHeld()).toBe(false)
        await act(async () => instancesOf('TextField').find(node => node.props['aria-label'] === 'Bid for Player A')!.props.onChange('0010'))
        expect(isPwaUpdateHeld()).toBe(true)
        await act(async () => press(findByLabel(renderer!.baseElement, 'Save bid for Player A')))
        expect((findByLabel(renderer!.baseElement, 'Bid for Player A') as HTMLInputElement).value).toBe('0010')
        expect(isPwaUpdateHeld()).toBe(true)
        await act(async () => press(findByLabel(renderer!.baseElement, 'Save bid for Player A')))
        expect((findByLabel(renderer!.baseElement, 'Bid for Player A') as HTMLInputElement).value).toBe('10')
        expect(isPwaUpdateHeld()).toBe(false)
    } finally {
        await act(async () => renderer?.unmount())
        renderer = undefined
        vi.unstubAllGlobals()
    }
})

it('opens the history for a finished claim', async () => {
    const onTimeline = vi.fn()
    await act(async () => { renderer = render(React.createElement(RosterClaimItem, {
        claim: { ...claim, status: 'failed_priority' }, cancellingId: null, onCancel: vi.fn(),
        onReorder: vi.fn(), onEditBid: vi.fn(), onTimeline,
    })) })
    await act(async () => { press(findByLabel(renderer!.baseElement, 'What happened?')) })
    expect(onTimeline).toHaveBeenCalledOnce()
})

it('opens the claimed and dropped players from their names without touching claim actions', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-08T12:00:00Z'))
    navigation.push.mockClear()
    const onCancel = vi.fn(), onReorder = vi.fn(), onEditBid = vi.fn()
    const dropped = { ...claim, playerTeam: 'BOS', playerPosition: 'PG', dropPlayerId: 'drop', dropPlayerName: 'Player B', dropPlayerNbaId: '456' }
    await act(async () => { renderer = render(React.createElement(RosterClaimItem, { claim: dropped, cancellingId: null, waiverMode: 'faab', onCancel, onReorder, onEditBid })) })
    const claimed = findByLabel(renderer!.baseElement, 'View Player A stats')
    expect(findAllByTestId(claimed, 'player-row-avatar')).toHaveLength(1)
    await act(async () => press(claimed))
    await act(async () => press(findByLabel(renderer!.baseElement, 'View Player B stats')))
    expect(navigation.push.mock.calls).toEqual([
        [tradePlayerDetailRoute({ playerId: 'player', name: 'Player A', nbaId: null, team: 'BOS', positions: ['PG'], injuryStatus: undefined, yearsExp: undefined, careerGames: undefined })],
        [tradePlayerDetailRoute({ playerId: 'drop', name: 'Player B', nbaId: '456' })],
    ])
    navigation.push.mockClear()
    await act(async () => { press(findByLabel(renderer!.baseElement, 'Cancel claim for Player A')) })
    await act(async () => { press(findByLabel(renderer!.baseElement, 'Move Player A claim up')) })
    expect(navigation.push).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledWith('claim')
    expect(onReorder).toHaveBeenCalledWith('claim', 'up')
})

it('removes pending edit and cancel controls when the scheduled claim run time passes while mounted', async () => {
    vi.stubGlobal('window', new EventTarget())
    vi.useFakeTimers()
    // 2026-10-11 00:00:00 America/Los_Angeles (PDT, UTC-7) is 2026-10-11T07:00:00Z.
    vi.setSystemTime(new Date('2026-10-11T06:59:59Z'))
    const { isPwaUpdateHeld } = await import('@/lib/pwa-update-guard')
    try {
        await act(async () => {
            renderer = render(React.createElement(RosterClaimItem, {
                claim, cancellingId: null, waiverMode: 'faab',
                onCancel: vi.fn(), onReorder: vi.fn(), onEditBid: vi.fn(),
            }))
        })
        expect(findAllByLabel(renderer!.baseElement, 'Cancel claim for Player A')).toHaveLength(1)
        expect(findAllByLabel(renderer!.baseElement, 'Save bid for Player A')).toHaveLength(1)
        expect(findAllByLabel(renderer!.baseElement, 'Move Player A claim up')).toHaveLength(1)
        await act(async () => instancesOf('TextField').find(node => node.props['aria-label'] === 'Bid for Player A')!.props.onChange('25'))
        expect(isPwaUpdateHeld()).toBe(true)

        await act(async () => { await vi.advanceTimersByTimeAsync(1500) })

        expect(findAllByLabel(renderer!.baseElement, 'Cancel claim for Player A')).toHaveLength(0)
        expect(findAllByLabel(renderer!.baseElement, 'Save bid for Player A')).toHaveLength(0)
        expect(findAllByLabel(renderer!.baseElement, 'Move Player A claim up')).toHaveLength(0)
        expect(findAllByLabel(renderer!.baseElement, 'Move Player A claim down')).toHaveLength(0)
        expect(findAllByLabel(renderer!.baseElement, 'Bid for Player A')).toHaveLength(0)
        expect(isPwaUpdateHeld()).toBe(false)
    } finally {
        await act(async () => renderer?.unmount())
        renderer = undefined
        vi.unstubAllGlobals()
    }
})
