// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ScoreBreakdownSheet } from '@/components/ScoreBreakdownSheet'
import type { LineupPlayer } from '@/lib/lineup'
import type { LiveStatLine } from '@/lib/games'
import { findAllByLabel, findByTestId, textHosts } from '@/tests/helpers/dom-tree'

vi.mock('@/components/ui/Sheet', () => ({ Sheet: 'Sheet' }))
vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))

let screen: RenderResult
afterEach(async () => { await act(async () => screen?.unmount()) })
const player: LineupPlayer = {
    rosterPlayerId: 'roster', playerId: 'player', displayName: 'Player One', position: 'PG',
    eligiblePositions: ['PG'], nbaTeam: 'BOS', nbaId: null, injuryStatus: null,
}
const zeroStats: LiveStatLine = {
    points: 0, rebounds: 0, assists: 0, steals: 0, blocks: 0, turnovers: 0, threeMade: 0,
    fgMade: 0, fgAttempted: 0, ftMade: 0, ftAttempted: 0, fouls: 0,
    doubleDouble: false, tripleDouble: false, minutesPlayed: 1, didNotPlay: false,
}
const props = { visible: true, onClose: vi.fn(), slotType: 'PG', settings: { points: 1, rebounds: 1.2 }, mine: { player }, theirs: { player } }
const texts = () => textHosts(screen.baseElement).map(node => node.textContent)

it('shows compact scoring rules until either player has stats, including a zero score', async () => {
    await act(async () => { screen = render(React.createElement(ScoreBreakdownSheet, props)) })
    expect(findAllByLabel(screen.baseElement, 'Scoring rules')).toHaveLength(1)
    expect(texts()).toEqual(expect.arrayContaining(['Points', '+1 each', 'Rebounds', '+1.2 each']))
    expect(texts()).not.toContain('Stat')
    expect(texts()).not.toContain('FP')
    expect(texts()).not.toContain('–')
    await act(async () => screen.rerender(React.createElement(ScoreBreakdownSheet, { ...props, mine: { player, stats: zeroStats } })))
    expect(findAllByLabel(screen.baseElement, 'Scoring rules')).toHaveLength(0)
    expect(texts()).toContain('Stat')
    expect(texts()).toContain('FP')
    expect(findByTestId(screen.baseElement, 'score-breakdown-total').textContent).toBe('0')
    expect(texts()).toContain('0')
})
