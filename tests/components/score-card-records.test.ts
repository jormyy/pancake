import React from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { ScoreCard } from '@/components/ScoreCard'
import type { Matchup } from '@/lib/scoring'
import { labelOf, press, pressables, testIdOf, textHosts } from '@/tests/helpers/host-tree'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/components/ui/Badge', () => ({ Badge: 'Badge' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
it('keeps each team record beside its name and score', async () => {
    const matchup = { myTeamName: 'Mine', opponentTeamName: 'Other', myWins: 0, myLosses: 0, opponentWins: 1, opponentLosses: 2, myPoints: 123, opponentPoints: 117, weekNumber: 2 } as Matchup
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(ScoreCard, { matchup, compact: true })) })
    const text = textHosts(screen.root).map(node => node.props.children).flat().join(' ')
    expect(text).toContain('0-0')
    expect(text).toContain('1-2')
    await act(async () => screen.unmount())
})

it('places accessible 44px navigation targets outside the team identity blocks', async () => {
    const previous = vi.fn(), next = vi.fn()
    const matchup = { myTeamName: 'Mine', opponentTeamName: 'Other', weekNumber: 2 } as Matchup
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(ScoreCard, { matchup, onPreviousMatchup: previous, onNextMatchup: next })) })
    const buttons = pressables(screen.root)
    expect(buttons.map(labelOf)).toEqual(['Previous matchup', 'Next matchup'])
    // The navigation class makes each a 44px square target.
    expect(buttons.every(button => String(button.props.className).split(' ').includes('navigation'))).toBe(true)
    expect(buttons[0].parent!.children.map(child => typeof child === 'string' ? child : testIdOf(child) ?? labelOf(child))).toEqual(['Previous matchup', 'matchup-team-left', 'matchup-team-right', 'Next matchup'])
    await act(async () => { press(buttons[0]); press(buttons[1]) })
    expect(previous).toHaveBeenCalledOnce()
    expect(next).toHaveBeenCalledOnce()
    await act(async () => screen.unmount())
})
