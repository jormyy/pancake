// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ScoreCard } from '@/components/ScoreCard'
import { colors } from '@/constants/tokens'
import type { Matchup } from '@/lib/scoring'
import { labelOf, press, pressables, testIdOf, textHosts } from '@/tests/helpers/dom-tree'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))

const matchup = { myTeamName: 'Mine', opponentTeamName: 'Other', myWins: 0, myLosses: 0, opponentWins: 1, opponentLosses: 2, myPoints: 123, opponentPoints: 117, weekNumber: 2 } as Matchup

it('shows a neutral tie without highlighting either final score as the winner', () => {
    const final = { ...matchup, opponentPoints: matchup.myPoints, isFinalized: true, iWon: null }
    const card = render(React.createElement(ScoreCard, { matchup: final }))
    try {
        expect(card.getByText('Tie').style.color).toBe(colors.textMuted)
        expect(card.getAllByText('123').map(score => score.classList.contains('scoreWin'))).toEqual([false, false])
    } finally { card.unmount() }
})

it('keeps each team record beside its name and score', async () => {
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(ScoreCard, { matchup, compact: true })) })
    const text = textHosts(screen.baseElement).map(node => node.textContent).flat().join(' ')
    expect(text).toContain('0-0')
    expect(text).toContain('1-2')
    await act(async () => screen.unmount())
})

it('places accessible 44px navigation targets outside the team identity blocks', async () => {
    const previous = vi.fn(), next = vi.fn()
    const matchup = { myTeamName: 'Mine', opponentTeamName: 'Other', weekNumber: 2 } as Matchup
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(ScoreCard, { matchup, onPreviousMatchup: previous, onNextMatchup: next })) })
    const buttons = pressables(screen.baseElement)
    expect(buttons.map(labelOf)).toEqual(['Previous matchup', 'Next matchup'])
    // The navigation class makes each a 44px square target.
    expect(buttons.every(button => String(button.className).split(' ').includes('navigation'))).toBe(true)
    expect([...buttons[0].parentElement!.children].map(child => testIdOf(child) ?? labelOf(child))).toEqual(['Previous matchup', 'matchup-team-left', 'matchup-team-right', 'Next matchup'])
    await act(async () => { await press(buttons[0]); press(buttons[1]) })
    expect(previous).toHaveBeenCalledOnce()
    expect(next).toHaveBeenCalledOnce()
    await act(async () => screen.unmount())
})
