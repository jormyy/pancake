// @vitest-environment happy-dom
import './helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { describe, expect, it, vi } from 'vitest'
import { TradeDetailsPanel } from '@/components/trades/TradeDetailsPanel'
import { trade } from './helpers/fixtures'
import type { RoutedTradeItem } from '@/lib/trades'

const league = vi.hoisted(() => ({ id: 'league-a', taxi_slots: 3, allow_inactive_trades: false }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ currentLeague: league }) }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
vi.mock('@/components/trades/TradeReviewCancellation', () => ({ TradeReviewCancellation: () => null }))
vi.mock('@/components/TaxiAcquisitionChoice', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ TaxiAcquisitionChoice: mockHost('TaxiAcquisitionChoice') }) })
vi.mock('@/components/trades/PendingTradeRosterPlan', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PendingTradeRosterPlan: mockHost('PendingTradeRosterPlan') }) })
vi.mock('@/components/trades/MultiTeamTradeOverview', () => ({ MultiTeamTradeOverview: () => null }))
vi.mock('@/components/trades/TradeCard', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    AssetList: () => null, StatusChip: () => null, TradeActionButtons: mockHost('TradeActionButtons'),
    tradeFlowItem: () => null,
    tradeCardModel: () => ({ opponentName: mockHost('Team B'), meta: [], receives: [], gives: [] }),
}) })

const incoming = { kind: 'player', playerId: 'incoming', playerName: 'Incoming', position: 'PG', nbaTeam: 'BOS', fromMemberId: 'member-b', toMemberId: 'member-a' } as const
const actions = { acting: false, onAccept: vi.fn(), onReject: vi.fn(), onVeto: vi.fn(), onWithdraw: vi.fn(), onTaxiDestination: vi.fn(), onRosterPlan: vi.fn() }

describe('trade roster destination', () => {
    it.each([false, true])('uses one full plan editor when inactive trades are %s', async (allowInactive) => {
        league.allow_inactive_trades = allowInactive
        const item: RoutedTradeItem = { ...incoming, yearsExp: 0, nbaDraftNumber: 12 }
        const value = trade({ status: 'pending', routedItems: [item] })
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(TradeDetailsPanel, {
            context: { trade: value, myMemberId: 'member-a', tab: 'offers' }, actions, onAnalyze: vi.fn(),
        })) })
        expect(findAllMocks(renderer.baseElement, 'TaxiAcquisitionChoice')).toHaveLength(0)
        await act(async () => findMock(renderer.baseElement, 'TradeActionButtons').props.actions.onAccept())
        const editors = findAllMocks(renderer.baseElement, 'PendingTradeRosterPlan')
        expect(editors).toHaveLength(1)
        expect(editors[0].props.onConfirmed).toBeTypeOf('function')
        expect(editors[0].props.onCancel).toBeTypeOf('function')
        expect(editors[0].props.memberId).toBe('member-a')
        await act(async () => renderer.unmount())
    })

    it('does not expose destination controls after acceptance', async () => {
        const value = trade({ status: 'accepted', routedItems: [{ ...incoming, yearsExp: 0 }] })
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(TradeDetailsPanel, {
            context: { trade: value, myMemberId: 'member-a', tab: 'offers' }, actions, onAnalyze: vi.fn(),
        })) })
        expect(findAllMocks(renderer.baseElement, 'TaxiAcquisitionChoice')).toHaveLength(0)
        expect(findAllMocks(renderer.baseElement, 'PendingTradeRosterPlan')).toHaveLength(0)
        await act(async () => renderer.unmount())
    })
})
