// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TransactionHistory } from '@/components/player/TransactionHistory'
import type { TransactionHistoryEntry } from '@/lib/players'
import { press, pressables, textHosts } from './helpers/dom-tree'
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))

const getPlayerTransactionHistory = vi.hoisted(() => vi.fn())

vi.mock('@/lib/players', () => ({ getPlayerTransactionHistory }))
vi.mock('@/constants/tokens', () => ({
    colors: { textPrimary: '#000', textPlaceholder: '#777', separator: '#ddd', textMuted: '#666', primaryDark: '#111' },
    typeScale: { small: { fontSize: 12, lineHeight: 14 } },
    fontWeight: { bold: '700', semibold: '600' },
    spacing: { md: 12, xxs: 2, lg: 16 },
    radii: { md: 4 },
    table: { rowHeight: 52 },
    textStyles: { sectionLabel: {}, rowTitle: {}, meta: {}, body: {} },
}))


const transaction = (id: string, label: string): TransactionHistoryEntry => ({
    id,
    transactionType: 'trade',
    label,
    teamName: `${label} Team`,
    occurredAt: '2026-07-09T10:00:00Z',
})

const page = (prefix: string) => Array.from({ length: 20 }, (_, index) => transaction(`${prefix}-${index}`, `${prefix} ${index}`))

describe('player transaction history identity', () => {
    it('switches cached identities synchronously and ignores stale pagination', async () => {
        let resolvePage!: (value: TransactionHistoryEntry[]) => void
        const pending = new Promise<TransactionHistoryEntry[]>((resolve) => { resolvePage = resolve })
        getPlayerTransactionHistory.mockReturnValue(pending)
        let renderer!: RenderResult
        await act(async () => {
            renderer = render(React.createElement(TransactionHistory, {
                playerId: 'player-a', leagueId: 'league-a', transactions: page('Alpha'),
            }))
        })
        const loadMore = pressables(renderer.baseElement)[0]
        await act(async () => { void press(loadMore); await Promise.resolve() })

        await act(async () => {
            renderer.rerender(React.createElement(TransactionHistory, {
                playerId: 'player-b', leagueId: 'league-b', transactions: [transaction('bravo', 'Bravo')],
            }))
        })
        const visibleText = () => textHosts(renderer.baseElement).map((node) => node.textContent).flat().join(' ')
        expect(visibleText()).toContain('Bravo')
        expect(visibleText()).not.toContain('Alpha')

        await act(async () => { resolvePage([transaction('stale', 'Stale Alpha')]); await pending })
        expect(visibleText()).toContain('Bravo')
        expect(visibleText()).not.toContain('Stale Alpha')
        await act(async () => { renderer.unmount() })
    })
})
