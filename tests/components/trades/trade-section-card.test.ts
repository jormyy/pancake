// @vitest-environment happy-dom
import '../../helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { headingHosts, textHosts } from '@/tests/helpers/dom-tree'
import { afterEach, expect, it, vi } from 'vitest'
import { TradeCardFrame, TradeEmptyRow, TradeOfferRow, TradeSectionRow } from '@/components/trades/TradeListRow'

const cardProps: Record<string, unknown>[] = []

vi.mock('@/components/trades/PendingTradeRosterPlan', () => ({ PendingTradeRosterPlan: () => null }))
vi.mock('@/components/trades/TradeCard', () => ({
    TradeCard: (props: Record<string, unknown>) => {
        cardProps.push(props)
        return null
    },
}))
vi.mock('@/components/trades/TradeBlockNoteEditor', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ TradeBlockNoteEditor: mockHost('TradeBlockNoteEditor') }) })
vi.mock('@/hooks/use-jersey-number', () => ({ useJerseyNumber: () => null }))

let screen: RenderResult | null = null

afterEach(async () => {
    if (screen) await act(async () => { screen?.unmount() })
    screen = null
    cardProps.length = 0
})

it('keeps a section band and its empty row inside one card', async () => {
    await act(async () => {
        screen = render(React.createElement(TradeCardFrame, { first: true, last: true } as React.ComponentProps<typeof TradeCardFrame>,
            React.createElement(TradeSectionRow, { item: { _type: 'header', label: 'Incoming' } }),
            React.createElement(TradeEmptyRow, { item: { _type: 'empty', key: 'incoming-offers', message: 'No incoming offers.' } })))
    })
    const card = screen!.container.firstElementChild as HTMLElement
    const texts = textHosts(card).map(node => node.textContent)
    expect(texts).toContain('Incoming')
    expect(texts).toContain('No incoming offers.')
    expect(headingHosts(card)).toHaveLength(1)
})

it('renders a list trade as an embedded row inside the section card', async () => {
    const onAction = () => {}
    await act(async () => {
        screen = render(React.createElement(TradeOfferRow, {
            item: { _type: 'trade', trade: { id: 'trade-1' } },
            myMemberId: 'me',
            tab: 'offers',
            tradeVetoMode: 'member_vote',
            isCommissioner: false,
            acting: false,
            onAccept: onAction,
            onReject: onAction,
            onVeto: onAction,
            onWithdraw: onAction,
            onAnalyze: onAction,
            embedded: true,
        } as never))
    })
    expect(cardProps).toHaveLength(1)
    expect(cardProps[0].embedded).toBe(true)
})

it('keeps a standalone band for the wide grid', async () => {
    await act(async () => {
        screen = render(React.createElement(TradeSectionRow, { item: { _type: 'header', label: 'League listings' }, standalone: true }))
    })
    const texts = textHosts(screen!.baseElement).map(node => node.textContent)
    expect(texts).toContain('League listings')
})
