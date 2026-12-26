// @vitest-environment happy-dom
import './helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findByTestId, press } from '@/tests/helpers/dom-tree'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { expect, it, vi } from 'vitest'
import { TradeAssetColumn } from '@/components/trades/TradeAssetColumn'
import { readTradeAssetLocks } from '@/lib/trades'
import type { AssetLock } from '@/lib/locked-assets'
import { rosterPlayer } from './helpers/fixtures'
import { storedDraftYear } from '@/lib/picks'

const state = vi.hoisted(() => ({ data: undefined as unknown }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member-a' }, currentLeague: { id: 'league' } }) }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: state.data }) }))
vi.mock('@/components/player/PlayerRowContent', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PlayerRowContent: mockHost('PlayerRowContent') }) })
vi.mock('@/components/roster/LockedAssetNotice', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    ...await vi.importActual('@/components/roster/LockedAssetNotice'), LockedAssetNotice: mockHost('LockedAssetNotice'),
}) })

const player = rosterPlayer()
const pending: AssetLock = { assetKind: 'player', assetId: player.players.id, sourceKind: 'trade', sourceId: 'pending', reason: 'Locked by trade pending.' }
const pick = { kind: 'pick' as const, pickId: 'pick', seasonYear: storedDraftYear(2028), round: 1, originalTeamName: 'Team A' }
const pickLock: AssetLock = { ...pending, assetKind: 'pick', assetId: pick.pickId }

it('uses the separate trading locks and tolerates snapshots without them', () => {
    expect(readTradeAssetLocks({ lockedAssets: [pending] })).toEqual([])
    expect(readTradeAssetLocks(null)).toEqual([])
    expect(readTradeAssetLocks({ tradeLockedAssets: [{ ...pending, sourceId: 'accepted' }, null] })).toEqual([{ ...pending, sourceId: 'accepted' }])
})

it.each(['pending', 'accepted', 'claim'])('selects assets according to %s locks', async source => {
    const locks = [pending, pickLock].map(lock => ({ ...lock, sourceId: source,
        sourceKind: source === 'claim' ? 'claim' as const : 'trade' as const }))
    state.data = { lockedAssets: locks, tradeLockedAssets: source === 'pending' ? [] : locks }
    const togglePlayer = vi.fn(), togglePick = vi.fn()
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(TradeAssetColumn, {
        memberId: 'member-a', roster: [player], picks: [pick], avgMap: new Map(), avgStatsMap: new Map(),
        selectedPlayerIds: new Set<string>(), selectedPickIds: new Set<string>(), onTogglePlayer: togglePlayer, onTogglePick: togglePick,
        emptyText: 'No players', testIdPrefix: 'assets',
    })) })
    const playerRow = findByTestId(view.baseElement, `assets-player-${player.players.id}`)
    const pickRow = findByTestId(view.baseElement, 'assets-pick-pick')
    expect((playerRow as HTMLButtonElement).disabled).toBe(source !== 'pending')
    expect((pickRow as HTMLButtonElement).disabled).toBe(source !== 'pending')
    if (source === 'pending') {
        await act(async () => { await press(playerRow); press(pickRow) })
        expect(togglePlayer).toHaveBeenCalledOnce()
        expect(togglePick).toHaveBeenCalledOnce()
        expect(findAllMocks(view.baseElement, 'LockedAssetNotice').every(node => node.props.locks.length === 0)).toBe(true)
    }
    expect([...view.baseElement.querySelectorAll<HTMLElement>('span')].map(node => String(node.textContent)).join(' ')).not.toContain('in other offers')
    await act(async () => view.unmount())
})
