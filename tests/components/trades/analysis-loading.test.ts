// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TradeAnalysisSummary } from '@/components/trades/TradeAnalysisSummary'
import type { DynastyTradeAnalysis } from '@pancake/core'
import { findAllByLabel, findByLabel, textHosts } from '../../helpers/dom-tree'

vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/components/player/PlayerRowContent', () => ({ PlayerRowContent: 'PlayerRowContent' }))
vi.mock('@/components/ui/DeferredContent', () => ({ DeferredContent: ({ ready, children }: { ready: boolean; children: React.ReactNode }) => ready ? children : null }))
let screen: RenderResult
const analysis: DynastyTradeAnalysis = { strategy: 'overall', assets: [], sources: [], confidence: 1, missingInputs: [], assumptions: [], teams: [
    { memberId: 'me', valuesSent: 10, valuesReceived: 25, impact: 15, shortTermPoints: 0, longTermValue: 0, packageEffect: 0, replacementEffect: 0, rosterSlotEffect: 0 },
] }
afterEach(async () => { await act(async () => screen?.unmount()) })
it('shows an accessible pending value until fresh analysis arrives', async () => {
    await act(async () => { screen = render(React.createElement(TradeAnalysisSummary, { analysis: null, loading: true, participantName: () => 'My team' })) })
    expect(findByLabel(screen.baseElement, 'Updating trade values').getAttribute('aria-busy')).toBe('true')
    expect(screen.baseElement.textContent).toContain('Updating values')
    await act(async () => screen.rerender(React.createElement(TradeAnalysisSummary, { analysis, loading: false, participantName: () => 'My team' })))
    expect(findAllByLabel(screen.baseElement, 'Updating trade values')).toHaveLength(0)
    expect(textHosts(screen.baseElement).some(node => [node.textContent].flat().join('') === 'Received 25 · Sent 10 · Cuts 0')).toBe(true)
})
it('replaces obsolete totals with a loading status during revaluation', async () => {
    await act(async () => { screen = render(React.createElement(TradeAnalysisSummary, { analysis, loading: true, participantName: () => 'My team' })) })
    expect(findByLabel(screen.baseElement, 'Updating trade values').getAttribute('aria-busy')).toBe('true')
    expect(screen.baseElement.textContent).not.toContain('Received 25')
})
