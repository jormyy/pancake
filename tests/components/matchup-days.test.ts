// @vitest-environment happy-dom
import { createElement } from 'react'
import { fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DaySelector } from '@/components/DaySelector'

// The Matchup date strip must not shift a no-game date or carry its selection into the editor.
it('aligns no-game dates and highlights only the selected number on Matchup', () => {
    const days = [
        { date: '2026-12-30', dayLabel: 'W', dateNum: 30, hasGames: true, isToday: false, playingTeams: ['ATL', 'BOS'] },
        { date: '2026-12-31', dayLabel: 'T', dateNum: 31, hasGames: false, isToday: false, playingTeams: [] },
    ]
    const onSelect = vi.fn()
    const selector = (selectedDate: string, matchup: boolean) => createElement(DaySelector, { days, selectedDate, onSelect, compact: true, matchup })
    const screen = render(selector(days[0].date, true))
    try {
        const game = screen.getByRole('button', { name: 'Wednesday, December 30' })
        const quiet = screen.getByRole('button', { name: 'Thursday, December 31, no games' })
        expect(game.getAttribute('aria-current')).toBe('date')
        expect(quiet.children).toHaveLength(3)
        fireEvent.click(quiet)
        expect(onSelect).toHaveBeenCalledExactlyOnceWith(days[1].date)
        screen.rerender(selector(days[1].date, true))
        expect(quiet.getAttribute('aria-current')).toBe('date')
        expect(game.hasAttribute('aria-current')).toBe(false)
        expect(quiet.classList.contains('cellSelected')).toBe(false)
        expect(screen.getByText('31').classList.contains('numSelected')).toBe(true)
        screen.rerender(selector(days[1].date, false))
        expect(quiet.classList.contains('cellSelected')).toBe(true)
    } finally { screen.unmount() }
})
