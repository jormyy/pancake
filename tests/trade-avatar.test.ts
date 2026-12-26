// @vitest-environment happy-dom
import './helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { textHosts } from '@/tests/helpers/dom-tree'
import { findMock } from '@/tests/helpers/mock-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssetList } from '@/components/trades/TradeCard'
import { TradeBlockListingRow, TradeBlockPlayerRow } from '@/components/trades/TradeListRow'
import type { TradeItem } from '@/lib/trades'
import { rosterPlayer } from './helpers/fixtures'
vi.mock('@/components/trades/PendingTradeRosterPlan', () => ({ PendingTradeRosterPlan: () => null }))

vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/components/trades/MultiTeamTradeOverview', () => ({ MultiTeamTradeOverview: () => null }))
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => '/player-headshot', yearShort: String }))
vi.mock('@/lib/player-context', () => ({ playerEligiblePositions: () => [], playerIsBirthdayToday: () => false, playerSeasonContextText: () => '' }))

const asset: Extract<TradeItem, { kind: 'player' }> = { kind: 'player', playerId: 'player-a', playerName: 'Player A', nbaId: '123', position: 'PG', nbaTeam: 'BOS' }
let renderer: RenderResult | null = null

afterEach(async () => {
    if (renderer) await act(async () => renderer?.unmount())
    renderer = null
})

async function expectPlayerAvatar(element: React.ReactElement) {
    await act(async () => { renderer = render(element) })
    const avatar = findMock(renderer!.baseElement, 'Avatar')
    expect(avatar.props.name).toBe('Player A')
    expect(avatar.props.uri).toBe('/player-headshot')
}

describe('trade player identity', () => {
    it('keeps card and detail identities on the shared avatar contract', async () => {
        await expectPlayerAvatar(React.createElement(AssetList, { items: [asset], label: 'You receive' }))
    })

    it('keeps league block identities on the shared avatar contract', async () => {
        await expectPlayerAvatar(React.createElement(TradeBlockListingRow, {
            item: { _type: 'blockItem', item: { id: 'listing', memberId: 'other', teamName: 'Other', asset, note: null, updatedAt: '2026-10-24T12:00:00Z' } },
            myMemberId: 'mine', blockBusyId: null, onRemove: vi.fn(), onSaveNote: vi.fn(),
        }))
    })

    it('keeps owned block identities on the shared avatar contract', async () => {
        const player = rosterPlayer()
        await expectPlayerAvatar(React.createElement(TradeBlockPlayerRow, {
            item: { _type: 'blockPlayer', player: { ...player, players: { ...player.players, nba_id: '123' } } },
            listed: false, busy: false, blockAvgMap: new Map(), blockAvgStatsMap: new Map(), onList: vi.fn(),
        }))
    })
})

it.each(['active', 'ir', 'taxi'] as const)('shows %s locations on Block listings and pickers', async location => {
    await act(async () => { renderer = render(React.createElement(TradeBlockListingRow, {
        item: { _type: 'blockItem', item: { id: 'listing', memberId: 'other', teamName: 'Other', asset, note: null, updatedAt: '2026-10-24T12:00:00Z', rosterLocation: location } },
        myMemberId: 'mine', blockBusyId: null, onRemove: vi.fn(), onSaveNote: vi.fn(),
    })) })
    const label = location === 'active' ? 'Active' : location.toUpperCase()
    expect(textHosts(renderer!.baseElement).map(node => node.textContent).flat().join('')).toContain(`Other · ${label}`)
    const player = rosterPlayer({ is_on_ir: location === 'ir', is_on_taxi: location === 'taxi' })
    await act(async () => renderer!.rerender(React.createElement(TradeBlockPlayerRow, {
        item: { _type: 'blockPlayer', player }, listed: false, busy: false,
        blockAvgMap: new Map(), blockAvgStatsMap: new Map(), onList: vi.fn(),
    })))
    expect(textHosts(renderer!.baseElement).map(node => node.textContent).flat().join('')).toContain(label)
})
