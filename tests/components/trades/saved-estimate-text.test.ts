import React from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { SavedTradeEstimate } from '@/components/trades/SavedTradeEstimate'
import type { Trade } from '@/lib/trades'
import { trade } from '../../helpers/fixtures'

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: 'View', Text: 'Text', StyleSheet: { create: (value: unknown) => value } }))
vi.mock('@/components/Motion', () => ({ MotionPressable: 'Pressable' }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: null, currentLeague: null }) }))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: vi.fn() }))
vi.mock('@/components/trades/TradeAnalysisSummary', () => ({ TradeAnalysisSummary: 'Summary' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
it('keeps estimate numbers without saved date or source captions', async () => {
    const value = trade({ estimate: { quoteId: 'quote', modelVersion: 'onenumber-trade-curve-v6', inputVersion: '1', createdAt: '2026-10-27T12:00:00Z', teams: [{ memberId: 'member-a', valuesSent: 100, valuesReceived: 120, impact: 20, shortTermPoints: 0, longTermValue: 0, packageEffect: 0, replacementEffect: 0, rosterSlotEffect: 0 }] } })
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(SavedTradeEstimate, { trade: value, myMemberId: 'member-a' })) })
    const text = screen.root.findAllByType('Text' as React.ElementType).map(node => React.Children.toArray(node.props.children).join('')).join('\n')
    expect(text).toContain('Team A: 120 · Net +20')
    expect(text).toContain('Team A wins · 16.67% gap')
    expect(text).not.toMatch(/Saved |Saved estimate and sources/)
    await act(async () => screen.unmount())
})

// The approved plan values a pick from its slot odds and, once the draft order sets its slot, by that slot's tier. Team
// A's 600 player was valued against Team B's first-rounder at the round's middle price, 496.7; the draft order has
// since set that pick first, the early price of 750.1, before the open offer was valued again. Its totals use the new
// price with Team B's saved roster effect of -31.25 and the saved price of everything else, so the player's newer 610
// does not count; the completed trade keeps the totals it was decided on.
it('shows an open offer\'s totals from a pick\'s current price and keeps a completed trade\'s saved totals', async () => {
    const team = { impact: 0, shortTermPoints: 0, longTermValue: 0, packageEffect: 0, replacementEffect: 0 }
    const estimate = { quoteId: 'quote', modelVersion: 'onenumber-trade-curve-v6', inputVersion: '1', createdAt: '2026-12-16T12:00:00Z',
        teams: [{ ...team, memberId: 'member-a', valuesSent: 77.76, valuesReceived: 30.232273, adjustedValue: 30.232273, netValue: -47.527727, rosterSlotEffect: 0 },
            { ...team, memberId: 'member-b', valuesSent: 30.232273, valuesReceived: 77.76, adjustedValue: 46.51, netValue: 16.277727, rosterSlotEffect: -31.25 }],
        assets: [{ assetId: 'player-1', values: { overall: 600 } }, { assetId: 'pick-1', values: { overall: 496.7 } }] } as unknown as Trade['estimate']
    const routedItems = [{ kind: 'player', playerId: 'player-1', fromMemberId: 'member-a', toMemberId: 'member-b', tradeValue: 610 },
        { kind: 'pick', pickId: 'pick-1', fromMemberId: 'member-b', toMemberId: 'member-a', tradeValue: 750.1 }] as unknown as Trade['routedItems']
    const shown = async (status: Trade['status']) => {
        let screen!: ReturnType<typeof create>
        await act(async () => { screen = create(React.createElement(SavedTradeEstimate, { trade: trade({ status, estimate, routedItems }), myMemberId: 'member-a' })) })
        const text = screen.root.findAllByType('Text' as React.ElementType).map(node => React.Children.toArray(node.props.children).join(''))
        await act(async () => screen.unmount())
        return text
    }
    expect(await shown('pending')).toEqual(['Team A: 237.46 · Net +159.7', 'Team B: 46.51 · Net -190.95', 'Team A wins · 80.41% gap'])
    expect(await shown('completed')).toEqual(['Team A: 30.23 · Net -47.53', 'Team B: 46.51 · Net +16.28', 'Team B wins · 35% gap'])
})
