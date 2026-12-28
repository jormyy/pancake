// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AuctionIdlePanel } from '@/components/league/draft-room/AuctionIdlePanel'
import { textHosts } from './helpers/dom-tree'
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))

vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))
vi.mock('@/components/Motion', () => ({ PressButton: 'PressButton' }))
vi.mock('@/lib/draft', () => ({ NOMINATION_ORDER_MODE_LABELS: { user_nominated: "Manager's choice" } }))
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => undefined }))

it('keeps the nomination hint through first connection and reports a later connection loss', async () => {
    const controller = {
        state: { draft: { status: 'in_progress', nominationOrderMode: 'user_nominated' }, order: [], currentNominatorMemberId: 'me' },
        realtimeConnected: false, actionsReady: false, nominating: false, setNominating: vi.fn(), loadError: null,
    } as unknown as React.ComponentProps<typeof AuctionIdlePanel>['controller']
    const tree = () => React.createElement(AuctionIdlePanel, { controller: { ...controller }, memberId: 'me', compact: false })
    let screen!: RenderResult
    await act(async () => { screen = render(tree()) })
    const text = () => textHosts(screen.baseElement).map(node => node.textContent)
    try {
        const first = text()
        expect(first).toContain("Nomination order: Manager's choice")
        expect(first).not.toContain('Reconnecting live draft. Nominations stay disabled.')
        controller.realtimeConnected = true
        await act(async () => screen.rerender(tree()))
        expect(text()).toEqual(first)
        controller.realtimeConnected = false
        await act(async () => screen.rerender(tree()))
        expect(text()).toContain('Reconnecting live draft. Nominations stay disabled.')
    } finally { await act(async () => screen.unmount()) }
})
