// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { elements, findAllByTestId, labelOf, press, pressables, testIdOf, textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { afterEach, expect, it, vi } from 'vitest'
import { TradeCard } from '@/components/trades/TradeCard'
import { trade } from '../helpers/fixtures'
import { ActivityFeed } from '@/components/league/LeagueActivityFeed'
import { tradePlayerDetailRoute } from '@/components/player/navigation'
import { playerHeadshotUrl } from '@/lib/format'
import type { TransactionRow } from '@/lib/transactions'
import { storedDraftYear } from '@/lib/picks'


const navigation = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('@/lib/navigation', () => ({ useRouter: () => navigation }))
vi.mock('@/components/Motion', () => ({ PressButton: 'button' }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: vi.fn() } }))
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/Badge', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Badge: mockHost('Badge'), InjuryBadge: mockHost('InjuryBadge') }) })
vi.mock('@/components/PosTag', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PosTag: mockHost('PosTag') }) })

vi.mock('@/lib/shared/api', () => ({ apiPost: vi.fn(), API_URL: 'http://127.0.0.1:54321/functions/v1/api' }))
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/components/ui/VirtualList', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ VirtualList: mockHost('VirtualList') }) })
vi.mock('@/components/ui', () => ({ usePageMetrics: () => ({ padX: 16 }) }))
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'UTC' }))
vi.mock('@/hooks/use-jersey-number', () => ({ useJerseyNumber: () => null }))
vi.mock('@/components/trades/SavedTradeEstimate', () => ({ SavedTradeEstimate: () => null }))

const item: TransactionRow = {
    id: 'completed', memberId: 'a', targetMemberId: 'b', teamName: 'Owls', targetTeamName: 'Foxes',
    playerId: null, playerName: 'Trade completed', position: null, eligiblePositions: [], nbaId: null,
    transactionType: 'trade_completed', isSystem: true, occurredAt: '2026-11-10T12:00:00Z',
    title: 'Trade completed', body: 'Long trade summary that the compact card replaces.',
    participantTeamNames: ['Owls', 'Foxes'],
    tradePlayers: [
        { kind: 'player', playerId: 'low', playerName: 'Low', tradeValue: 100, nbaId: '123', position: 'PG', nbaTeam: 'BOS', eligiblePositions: ['PG'], fromMemberId: 'b', toMemberId: 'a', fromTeamName: 'Foxes', toTeamName: 'Owls' },
        { kind: 'player', playerId: 'high', playerName: 'High', tradeValue: 900, nbaId: '456', position: 'C', nbaTeam: 'DEN', eligiblePositions: ['C'], fromMemberId: 'b', toMemberId: 'a', fromTeamName: 'Foxes', toTeamName: 'Owls' },
    ],
    tradePicks: [
        { kind: 'pick', pickId: 'r2', seasonYear: storedDraftYear(2027), round: 2, originalTeamName: 'Foxes', fromMemberId: 'b', toMemberId: 'a', fromTeamName: 'Foxes', toTeamName: 'Owls' },
        { kind: 'pick', pickId: 'r1-later', seasonYear: storedDraftYear(2029), round: 1, originalTeamName: 'Foxes', fromMemberId: 'b', toMemberId: 'a', fromTeamName: 'Foxes', toTeamName: 'Owls' },
        { kind: 'pick', pickId: 'r1', seasonYear: storedDraftYear(2028), round: 1, originalTeamName: 'Foxes', fromMemberId: 'b', toMemberId: 'a', fromTeamName: 'Foxes', toTeamName: 'Owls' },
        { kind: 'pick', pickId: 'earliest', seasonYear: storedDraftYear(2027), round: 1, originalTeamName: 'Foxes', fromMemberId: 'b', toMemberId: 'a', fromTeamName: 'Foxes', toTeamName: 'Owls' },
        { kind: 'pick', pickId: 'other', seasonYear: storedDraftYear(2028), round: 1, originalTeamName: 'Owls', fromMemberId: 'a', toMemberId: 'b', fromTeamName: 'Owls', toTeamName: 'Foxes' },
    ],
}
const trees: RenderResult[] = []
afterEach(async () => {
    await act(async () => trees.splice(0).forEach(tree => tree.unmount()))
    navigation.push.mockClear()
})
async function renderRow(event = item, myMemberId?: string) {
    let feed!: RenderResult
    let row!: RenderResult
    await act(async () => { feed = render(React.createElement(ActivityFeed, { transactions: [event], myMemberId })) })
    trees.push(feed)
    const renderItem = findMock(feed.baseElement, 'VirtualList').props.renderItem
    await act(async () => { row = render(renderItem({ item: event })) })
    trees.push(row)
    return row
}

function renderedAssets(tree: RenderResult) {
    return elements(tree.baseElement).filter(node => node.tagName === 'SPAN'
        && (testIdOf(node) === 'player-name-line' || /^\d{4} Round /.test(String(labelOf(node) ?? ''))))
        .map(node => React.Children.toArray(node.textContent).join(''))
}

it('shows a two-team trade with players first and picks ordered by year then round', async () => {
    const row = await renderRow()
    expect(findAllByTestId(row.baseElement, 'trade-activity-completed')).toHaveLength(1)
    const texts = textHosts(row.baseElement).map(node => node.textContent)
    expect(texts).toContain('Owls receives')
    expect(texts).toContain('Foxes receives')
    expect(texts).not.toContain(item.body)
    const avatars = findAllMocks(row.baseElement, 'Avatar')
    expect(avatars.map(node => node.props.uri)).toEqual([playerHeadshotUrl('456'), playerHeadshotUrl('123')])
    const links = pressables(row.baseElement)
    expect(links.map(node => labelOf(node))).toEqual(['View High stats', 'View Low stats'])
    const assetText = row.baseElement.textContent
    expect(assetText).not.toContain(' — from ')
    expect(assetText).toContain('2028 Round 1 (orig. Foxes)')
    expect(renderedAssets(row)).toEqual([
        'High', 'Low', '2027 Round 1 (orig. Foxes)', '2027 Round 2 (orig. Foxes)',
        '2028 Round 1 (orig. Foxes)', '2029 Round 1 (orig. Foxes)', '2028 Round 1 (orig. Owls)',
    ])
    expect(textHosts(row.baseElement).map(node => React.Children.toArray(node.textContent).join(''))).toContain('R1')
    await act(async () => await press(links[0]))
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith(tradePlayerDetailRoute({ playerId: 'high', name: 'High', nbaId: '456', team: 'DEN', positions: ['C'] }))
})

it('shows a three-team trade with players first and picks ordered by year then round', async () => {
    const row = await renderRow({ ...item, participantTeamNames: ['Owls', 'Foxes', 'Bears'], tradePlayers: [
        ...item.tradePlayers!,
        { ...item.tradePlayers![0], playerId: 'third', playerName: 'Third', fromMemberId: 'a', toMemberId: 'c', fromTeamName: 'Owls', toTeamName: 'Bears' },
    ], tradePicks: [
        ...item.tradePicks!,
        { kind: 'pick', pickId: 'bears-pick', seasonYear: storedDraftYear(2028), round: 1, originalTeamName: 'Bears', fromMemberId: 'c', toMemberId: 'a', fromTeamName: 'Bears', toTeamName: 'Owls' },
    ] }, 'a')
    const labels = textHosts(row.baseElement).map(node => labelOf(node)).filter((label): label is string => typeof label === 'string')
    expect(labels).toContain('2028 Round 1 (orig. Bears)')
    expect(labels.every(label => !label.includes(' — from '))).toBe(true)
    expect(renderedAssets(row)).toEqual([
        'High', 'Low', '2027 Round 1 (orig. Foxes)', '2027 Round 2 (orig. Foxes)',
        '2028 Round 1 (orig. Foxes)', '2028 Round 1 (orig. Bears)', '2029 Round 1 (orig. Foxes)',
        '2028 Round 1 (orig. Owls)', 'Third',
    ])
    const text = row.baseElement.textContent
    for (const team of ['Owls', 'Foxes', 'Bears']) expect(text).toContain(team)
    expect(textHosts(row.baseElement).filter(node => typeof node.textContent === 'string' && node.textContent.endsWith(' gets'))).toHaveLength(3)
    expect(pressables(row.baseElement)).toHaveLength(3)
})


it('shows the exchanged amounts for a FAAB-only trade', async () => {
    const row = await renderRow({ ...item, body: null, tradePlayers: [], tradePicks: [], tradeFaab: [
        { kind: 'faab', amount: 12, fromMemberId: 'a', toMemberId: 'b', fromTeamName: 'Owls', toTeamName: 'Foxes' },
        { kind: 'faab', amount: 8, fromMemberId: 'b', toMemberId: 'a', fromTeamName: 'Foxes', toTeamName: 'Owls' },
    ] })
    const text = row.baseElement.textContent
    expect(text).toContain('FAAB')
    expect(text).toContain('12')
    expect(text).toContain('8')
    expect(text).not.toContain('Nothing')
})


it('keeps legacy trades honest when asset details are missing', async () => {
    const row = await renderRow({ ...item, body: null, tradePlayers: [], tradePicks: [] })
    const text = row.baseElement.textContent
    expect(text).toContain('Owls')
    expect(text).toContain('Foxes')
    expect(text).toContain('Trade asset details are unavailable.')
    expect(text).not.toContain('Nothing')
})


// Every trade view lists picks in the Picks screen's order: by year, then round.
it('keeps Trades tab cards ordered by year then round', async () => {
    const offer = trade({ proposerMemberId: 'b', proposerTeamName: 'Foxes', recipientMemberId: 'a', recipientTeamName: 'Owls',
        routedItems: [
            ...item.tradePlayers!.map(player => ({ ...player, position: player.position ?? null, nbaTeam: player.nbaTeam ?? null })),
            ...item.tradePicks!.map(pick => ({ ...pick, fromMemberId: pick.fromMemberId!, toMemberId: pick.toMemberId! })),
        ],
    })
    let card!: RenderResult
    await act(async () => { card = render(React.createElement(TradeCard, {
        trade: offer, myMemberId: 'a', tab: 'history', acting: false,
        onAccept: vi.fn(), onReject: vi.fn(), onVeto: vi.fn(), onWithdraw: vi.fn(), onAnalyze: vi.fn(),
    })) })
    trees.push(card)
    expect(renderedAssets(card)).toEqual([
        'High', 'Low', '2027 Round 1 (orig. Foxes)', '2027 Round 2 (orig. Foxes)',
        '2028 Round 1 (orig. Foxes)', '2029 Round 1 (orig. Foxes)', '2028 Round 1 (orig. Owls)',
    ])
})
