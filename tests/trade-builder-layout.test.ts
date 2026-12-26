// @vitest-environment happy-dom
import React from 'react'
import { act, render as mount, type RenderResult } from '@testing-library/react'
import { elements, findAllByLabel, findAllByTestId, findByLabel } from '@/tests/helpers/dom-tree'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { expect, it, vi } from 'vitest'
import { MultiTeamTradeBuilder } from '@/components/trades/MultiTeamTradeBuilder'
import type { TradeParticipantView } from '@/lib/trade-ui-model'
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 402 }) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/components/ui/DeferredContent', () => ({ DeferredContent: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/trades/ParticipantTradePanel', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ParticipantTradePanel: mockHost('ParticipantTradePanel') }) })
vi.mock('@/components/trades/MultiTeamTradeOverview', () => ({ MultiTeamTradeOverview: () => null }))
vi.mock('@/lib/shared/api', () => ({ API_URL: 'http://127.0.0.1:54321/functions/v1/api' }))


const participant = (memberId: string): TradeParticipantView => ({
    memberId, destinationIds: [], defaultDestinationId: '', roster: [], picks: [],
    selectedPlayerIds: new Set(), selectedPickIds: new Set(), playerDestinationIds: {}, pickDestinationIds: {}, faabInputs: {},
})

const render = async () => {
    const change = vi.fn()
    let renderer!: RenderResult
    await act(async () => { renderer = mount(React.createElement(MultiTeamTradeBuilder, {
        participants: ['me', 'them', 'other'].map(participant),
        items: [{ kind: 'player', playerId: 'player', fromMemberId: 'me', toMemberId: 'them' }],
        myMemberId: 'me', faabEnabled: false, notes: '', notesError: null, expirationDays: '3', expirationError: null,
        rosterError: null, rosterLoading: false, avgMap: new Map(), avgStatsMap: new Map(), participantName: String, onRetry: change,
        onTogglePlayer: change, onTogglePick: change, onRemoveAsset: change,
        onPlayerDestinationChange: change, onPickDestinationChange: change, onFaabChange: change,
        onNotesChange: change, onExpirationDaysChange: change,
    })) })
    return renderer
}

it('stacks one card per team, you first, then the offer terms', async () => {
    const renderer = await render()
    const panels = findAllMocks(renderer.baseElement, 'ParticipantTradePanel')
    expect(panels.map(panel => panel.props.participant.memberId)).toEqual(['me', 'them', 'other'])
    const terms = findByLabel(renderer.baseElement, 'Offer terms')
    const stack = panels[0].parentElement!
    const children = stack.children.filter(child => typeof child !== 'string')
    expect(children.indexOf(panels[2])).toBeLessThan(children.findIndex(child => typeof child !== 'string' && elements(child).filter(node => node === terms).length > 0))
    await act(async () => renderer.unmount())
})

it('has no separate analyze step or sender tabs', async () => {
    const renderer = await render()
    expect(findAllByLabel(renderer.baseElement, 'Analyze trade proposal')).toHaveLength(0)
    expect(elements(renderer.baseElement).filter(node => node.getAttribute('role') === 'tab')).toHaveLength(0)
    expect(findAllByTestId(renderer.baseElement, 'trade-deal-summary')).toHaveLength(0)
    await act(async () => renderer.unmount())
})
