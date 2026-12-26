// @vitest-environment happy-dom
import './helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findAllByText, a11yState, findAllByLabel, findByLabel, hostParent, press } from '@/tests/helpers/dom-tree'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TradeCard } from '@/components/trades/TradeCard'
import { TradeOfferRow } from '@/components/trades/TradeListRow'
import { trade } from './helpers/fixtures'
vi.mock('@/components/trades/PendingTradeRosterPlan', () => ({ PendingTradeRosterPlan: () => null }))

const timelineNavigation = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member-a' }, currentLeague: { id: 'league' } }) }))
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: timelineNavigation.push }) }))
vi.mock('@/components/trades/MultiTeamTradeOverview', () => ({ MultiTeamTradeOverview: () => null }))
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => null, yearShort: String }))
vi.mock('@/lib/player-context', () => ({ playerEligiblePositions: () => [], playerSeasonContextText: () => '' }))
vi.mock('@/lib/trade-perspective', async (importOriginal) => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    ...await importOriginal<typeof import('@/lib/trade-perspective')>(),
    tradeDisplayPerspective: () => ({ receives: [], gives: [], receiveLabel: 'You receive', giveLabel: 'You give' }),
}) })

const completed = trade()
const ANALYZE = 'Revalue trade from Team A with current inputs'
let renderer: RenderResult | null = null

afterEach(async () => {
    if (renderer) await act(async () => { renderer?.unmount() })
    renderer = null
})

async function renderCard(overrides: Partial<React.ComponentProps<typeof TradeCard>> = {}) {
    await act(async () => {
        renderer = render(React.createElement(TradeCard, {
            trade: completed, myMemberId: 'member-a', tab: 'history', acting: false,
            onAccept: vi.fn(), onReject: vi.fn(), onVeto: vi.fn(), onWithdraw: vi.fn(), onAnalyze: vi.fn(),
            ...overrides,
        }))
    })
    return renderer!
}

describe('TradeCard analyze action', () => {
    it('lives in the card header beside the status and opens the analyzer', async () => {
        const onAnalyze = vi.fn()
        const tree = await renderCard({ onAnalyze })

        const analyze = findByLabel(tree.baseElement, ANALYZE)
        // TradeCard.module.css gives linkButton its touch height.
        expect((analyze as HTMLButtonElement).disabled).toBe(false)
        expect(String(analyze.className).split(' ')).toContain('linkButton')
        const controls = hostParent(analyze)!
        expect(findAllByText(controls, 'Completed').length).toBeGreaterThan(0)
        expect(findAllByText(hostParent(controls)!, 'Team B').length).toBeGreaterThan(0)

        await act(async () => { await press(analyze) })
        expect(onAnalyze).toHaveBeenCalledTimes(1)
    })

    it('omits the timeline link from the compact card', async () => {
        const tree = await renderCard()
        expect(findAllByLabel(tree.baseElement, 'What happened?')).toHaveLength(0)
    })

    it('is disabled while another trade action is in flight', async () => {
        const tree = await renderCard({ onAnalyze: vi.fn(), acting: true })
        const analyze = findByLabel(tree.baseElement, ANALYZE)
        expect((analyze as HTMLButtonElement).disabled).toBe(true)
        expect(a11yState(analyze)).toEqual({ disabled: true })
    })

    it('trade rows render exactly one analyze control, inside the card', async () => {
        const onAnalyze = vi.fn()
        await act(async () => {
            renderer = render(React.createElement(TradeOfferRow, {
                item: { _type: 'trade', trade: completed }, myMemberId: 'member-a', tab: 'history', tradeVetoMode: 'member_vote',
                isCommissioner: false, acting: false, onAccept: vi.fn(), onReject: vi.fn(), onVeto: vi.fn(),
                onWithdraw: vi.fn(), onAnalyze,
            }))
        })
        const controls = findAllByLabel(renderer!.baseElement, ANALYZE)
        expect(controls).toHaveLength(1)
        // The card renders one root, and the analyze control sits inside it rather than beside it.
        expect(renderer!.container.children).toHaveLength(1)
        const cardChildren = [...renderer!.container.firstElementChild!.children]
        expect(cardChildren.some((child) => child.getAttribute('aria-label') === ANALYZE)).toBe(false)
        await act(async () => { await press(controls[0]) })
        expect(onAnalyze).toHaveBeenCalledWith(completed)
    })
})
