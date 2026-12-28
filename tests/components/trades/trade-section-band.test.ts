// @vitest-environment happy-dom
import '../../helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TradeSectionRow } from '@/components/trades/TradeListRow'
import { headingHosts, textHosts } from '../../helpers/dom-tree'

vi.mock('@/components/trades/PendingTradeRosterPlan', () => ({ PendingTradeRosterPlan: () => null }))
vi.mock('@/components/trades/TradeCard', () => ({ TradeCard: 'TradeCard' }))
vi.mock('@/components/trades/TradeBlockNoteEditor', () => ({ TradeBlockNoteEditor: 'TradeBlockNoteEditor' }))
vi.mock('@/hooks/use-jersey-number', () => ({ useJerseyNumber: () => null }))

let screen: RenderResult | null = null

afterEach(async () => {
    if (screen) await act(async () => { screen?.unmount() })
    screen = null
})

it('gives every trade list section a titled band', async () => {
    await act(async () => {
        screen = render(React.createElement(TradeSectionRow, { item: { _type: 'header', label: 'Incoming' } }))
    })
    const labels = textHosts(screen!.baseElement).map(node => node.textContent)
    expect(labels).toContain('Incoming')
    expect(headingHosts(screen!.baseElement)).toHaveLength(1)
})
