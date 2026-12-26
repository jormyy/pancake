// @vitest-environment happy-dom
import '../../helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TradeAssetColumn } from '@/components/trades/TradeAssetColumn'
import { AssetSelectionRow } from '@/components/roster/LockedAssetNotice'
import { storedDraftYear } from '@/lib/picks'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/roster/LockedAssetNotice', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/roster/LockedAssetNotice')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, AssetSelectionRow: spyComponent('AssetSelectionRow', original.AssetSelectionRow) }
})

vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: null, currentLeague: null }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: null, loaded: false }) }))

let screen: RenderResult
afterEach(async () => { await act(async () => screen?.unmount()) })

const pick = (year: number, round: number, projectedSlot: number, originalTeamName: string) => ({
    kind: 'pick' as const, pickId: `${year}-${round}-${originalTeamName}`, seasonYear: storedDraftYear(year), round, originalTeamName, projectedSlot,
})

// The ask: the trade picker listed one manager's picks round first, so years jumped (2030 R1, 2031 R1, 2027 R2, ...).
// These are that manager's eight picks and projected slots, in the order the picker drew them, plus a second
// 2027 second-rounder projected ahead of theirs.
it('lists the picker\'s draft picks by year, then round, then projected slot, as the Picks screen does', async () => {
    const picks = [
        pick(2030, 1, 3, "Mike's Minions"), pick(2031, 1, 3, "Mike's Minions"), pick(2027, 2, 9, "Mike's Minions"),
        pick(2028, 2, 7, 'jeremy'), pick(2030, 2, 3, "Mike's Minions"), pick(2027, 3, 9, "Mike's Minions"),
        pick(2029, 3, 1, 'Justin'), pick(2030, 3, 3, "Mike's Minions"), pick(2027, 2, 4, 'jeremy'),
    ]
    await act(async () => {
        screen = render(React.createElement(TradeAssetColumn, {
            roster: [], picks, avgMap: new Map(), avgStatsMap: new Map(), selectedPlayerIds: new Set<string>(),
            selectedPickIds: new Set(["2030-2-Mike's Minions"]), onTogglePlayer: vi.fn(), onTogglePick: vi.fn(), emptyText: 'None',
        }))
    })
    expect(instancesOf('AssetSelectionRow').map(row => row.props.label)).toEqual([
        'Select 2027 Round 2 (projected pick 4 of round 2) pick via jeremy for trade',
        "Select 2027 Round 2 (projected pick 9 of round 2) pick via Mike's Minions for trade",
        "Select 2027 Round 3 (projected pick 9 of round 3) pick via Mike's Minions for trade",
        'Select 2028 Round 2 (projected pick 7 of round 2) pick via jeremy for trade',
        'Select 2029 Round 3 (projected pick 1 of round 3) pick via Justin for trade',
        "Select 2030 Round 1 (projected pick 3 of round 1) pick via Mike's Minions for trade",
        "Remove 2030 Round 2 (projected pick 3 of round 2) pick via Mike's Minions for trade",
        "Select 2030 Round 3 (projected pick 3 of round 3) pick via Mike's Minions for trade",
        "Select 2031 Round 1 (projected pick 3 of round 1) pick via Mike's Minions for trade",
    ])
})
