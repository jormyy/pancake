// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { labelOf, press, pressables } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { expect, it, vi } from 'vitest'
import { ActivityFeed } from '@/components/league/LeagueActivityFeed'
vi.mock('@/lib/trades', () => ({}))
vi.mock('@/components/trades/SavedTradeEstimate', () => ({ SavedTradeEstimate: () => null }))
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))

const { push } = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/components/player/PlayerRowContent', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PlayerRowContent: mockHost('PlayerRowContent') }) })
vi.mock('@/components/ui/VirtualList', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ VirtualList: mockHost('VirtualList') }) })
vi.mock('@/components/ui', () => ({ usePageMetrics: () => ({ padX: 16 }) }))
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/Badge', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Badge: mockHost('Badge') }) })
vi.mock('@/components/PosTag', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PosTag: mockHost('PosTag') }) })
vi.mock('@/lib/format', () => ({ timeAgo: () => '', playerHeadshotUrl: () => null }))
vi.mock('@/lib/transactions', () => ({ TRANSACTION_LABELS: {}, activityEventCategory: () => '', organizeActivity: (rows: unknown[]) => rows }))

it('keeps the same Activity list and rows while refreshing', async () => {
    const refresh = vi.fn(async () => {})
    const transactions: React.ComponentProps<typeof ActivityFeed>['transactions'] = []
    let screen!: RenderResult
    try {
        await act(async () => { screen = render(React.createElement(ActivityFeed, { transactions, onRefresh: refresh, refreshing: false })) })
        const list = findMock(screen.baseElement, 'VirtualList')
        await act(async () => screen.rerender(React.createElement(ActivityFeed, { transactions, onRefresh: refresh, refreshing: true })))
        expect(findMock(screen.baseElement, 'VirtualList')).toBe(list)
        expect(list.props.data).toBe(transactions)
    } finally { await act(async () => screen.unmount()) }
})

it('refreshes Activity from a web pull at the top of its list', async () => {
    const refresh = vi.fn(async () => {})
    let screen!: RenderResult
    try {
        await act(async () => { screen = render(React.createElement(ActivityFeed, { transactions: [], onRefresh: refresh })) })
        const list = findMock(screen.baseElement, 'VirtualList')
        expect(list.props.onTouchStart).toEqual(expect.any(Function))
        await act(async () => {
            list.props.onTouchStart({ touches: [{ pageX: 100, pageY: 100 }] })
            list.props.onTouchMove({ touches: [{ pageX: 100, pageY: 200 }] })
            list.props.onTouchEnd()
        })
        expect(refresh).toHaveBeenCalledOnce()
    } finally { await act(async () => screen.unmount()) }
})

it.each(['trade_completed', 'commissioner_announcement'])('links grouped players only for %s', async transactionType => {
    const item: React.ComponentProps<typeof ActivityFeed>['transactions'][number] = {
        id: 'event', memberId: null, teamName: 'Team', playerId: null, playerName: 'Trade completed', position: null,
        eligiblePositions: [], nbaId: null, transactionType, occurredAt: '2026-11-10T12:00:00Z', isSystem: true,
        tradePlayers: [
            { kind: 'player', playerId: 'low', playerName: 'Low', tradeValue: 100, fromMemberId: 'a', toMemberId: 'b', fromTeamName: 'E2E Team 1', toTeamName: 'E2E Team 2' },
            { kind: 'player', playerId: 'high', playerName: 'High', tradeValue: 900, fromMemberId: 'b', toMemberId: 'a', fromTeamName: 'E2E Team 2', toTeamName: 'E2E Team 1' },
        ],
    }
    let screen!: RenderResult
    let row!: RenderResult
    push.mockClear()
    try {
        await act(async () => { screen = render(React.createElement(ActivityFeed, { transactions: [item] })) })
        const renderItem = findMock(screen.baseElement, 'VirtualList').props.renderItem
        await act(async () => { row = render(renderItem({ item })) })
        const links = pressables(row.baseElement)
        expect(links.map(link => labelOf(link))).toEqual(transactionType === 'trade_completed' ? ['View High stats', 'View Low stats'] : [])
        if (transactionType === 'trade_completed') {
            expect(findAllMocks(row.baseElement, 'PlayerRowContent')).toHaveLength(2)
            expect(links.map(link => findMock(link, 'PlayerRowContent').props.name)).toEqual(['High', 'Low'])
            // A native button; TradePlayerLink.module.css gives it the touch height and focus outline.
            expect(links[0].tagName).toBe('BUTTON')
            expect(links[0].className).toContain('link')
            await act(async () => await press(links[0]))
            expect(push).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/player/[id]', params: expect.objectContaining({ id: 'high' }) }))
        }
    } finally {
        if (row) await act(async () => row.unmount())
        if (screen) await act(async () => screen.unmount())
    }
})

it.each(['trade_in', 'trade_out', 'fa_add', 'waiver_add', 'waiver_drop', 'fa_drop'])('opens individual stats for player activity: %s', async transactionType => {
    const item: React.ComponentProps<typeof ActivityFeed>['transactions'][number] = {
        id: 'event', memberId: 'a', teamName: 'A', playerId: 'player', playerName: 'Player', position: 'PG',
        eligiblePositions: ['PG'], nbaId: null, transactionType, occurredAt: '2026-11-10T12:00:00Z',
    }
    let screen!: RenderResult
    let row!: RenderResult
    push.mockClear()
    try {
        await act(async () => { screen = render(React.createElement(ActivityFeed, { transactions: [item] })) })
        const renderItem = findMock(screen.baseElement, 'VirtualList').props.renderItem
        await act(async () => { row = render(renderItem({ item })) })
        const links = pressables(row.baseElement)
        expect(links).toHaveLength(1)
        if (links.length) {
            expect(labelOf(links[0])).toBe('View Player stats')
            await act(async () => await press(links[0]))
            expect(push).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/player/[id]', params: expect.objectContaining({ id: 'player' }) }))
        }
    } finally {
        if (row) await act(async () => row.unmount())
        if (screen) await act(async () => screen.unmount())
    }
})

it('keeps an IR designation row non-tappable', async () => {
    const item: React.ComponentProps<typeof ActivityFeed>['transactions'][number] = {
        id: 'event', memberId: 'a', teamName: 'A', playerId: 'player', playerName: 'Player', position: 'PG',
        eligiblePositions: ['PG'], nbaId: null, transactionType: 'ir_designate', occurredAt: '2026-11-10T12:00:00Z',
    }
    let screen!: RenderResult
    let row!: RenderResult
    try {
        await act(async () => { screen = render(React.createElement(ActivityFeed, { transactions: [item] })) })
        const renderItem = findMock(screen.baseElement, 'VirtualList').props.renderItem
        await act(async () => { row = render(renderItem({ item })) })
        expect(pressables(row.baseElement)).toHaveLength(0)
    } finally {
        if (row) await act(async () => row.unmount())
        if (screen) await act(async () => screen.unmount())
    }
})
