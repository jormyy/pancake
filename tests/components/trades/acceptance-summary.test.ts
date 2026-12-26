// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { FeedbackProvider, feedbackBridge } from '@/components/ui/feedback'
import { tradeAcceptanceSummary } from '@/components/trades/acceptance-summary'
import { trade } from '../../helpers/fixtures'
import type { TradeRosterPreview } from '@/lib/trades'

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390 }) }))
vi.mock('@/components/ui/ModalLayer', () => ({ ModalLayer: ({ children }: React.PropsWithChildren) => children }))
vi.mock('@/components/Motion', () => ({ useReducedMotion: () => true }))
vi.mock('@/components/ui/Button', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
it.each([0, 1, 2])('renders compact acceptance text with %s required drops', async count => {
    const team: TradeRosterPreview = { memberId: 'me', teamName: 'Matthew', limits: { active: 20, ir: 2, taxi: 3 }, roster: ['active', 'ir', 'taxi'].flatMap((location, index) => Array.from({ length: [20, 2, 3][index] }, (_, n) => ({ playerId: `${location}-${n}`, name: 'Unrelated Roster Name', location: location as 'active' | 'ir' | 'taxi' }))), drops: Array.from({ length: count }, (_, n) => ({ playerId: String(n), name: `Drop ${n}` })), moves: [], error: null }
    const offer = trade({ routedItems: [{ kind: 'player', playerId: 'in', playerName: 'Incoming Player', position: 'PG', nbaTeam: 'BOS', fromMemberId: 'other', toMemberId: 'me' }, { kind: 'faab', amount: 5, fromMemberId: 'me', toMemberId: 'other' }] })
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(FeedbackProvider, null, null)) })
    await act(async () => { void feedbackBridge.api!.confirm({ title: 'Accept trade?', message: tradeAcceptanceSummary(offer, [team], 'me') }) })
    const text = [...screen.baseElement.querySelectorAll<HTMLElement>('span')].map(node => React.Children.toArray(node.textContent).join('')).join('\n')
    expect(text).toContain('You give: $5 FAAB\nYou get: Incoming Player\nMatthew: 20/20 · IR 2/2 · Taxi 3/3')
    expect(text).toContain('Completes after review.')
    expect(text).not.toContain('Unrelated Roster Name')
    if (count) expect(text).toContain(`Drops: ${team.drops.map(player => player.name).join(', ')}`)
    else expect(text).not.toContain('must drop')
    await act(async () => screen.unmount())
})
