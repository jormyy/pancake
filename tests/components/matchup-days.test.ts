// @vitest-environment happy-dom
import { createElement } from 'react'
import { fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DaySelector } from '@/components/DaySelector'
import { componentTokens, themeVariablesCss } from '@/constants/tokens'

// Edit lineup and Matchup share the number highlight, not the space around the buttons.
it('moves the circle to a quiet date without tinting the whole day in either layout', () => {
    const days = [
        { date: '2026-12-30', dayLabel: 'W', dateNum: 30, hasGames: true, isToday: false, playingTeams: ['ATL', 'BOS'] },
        { date: '2026-12-31', dayLabel: 'T', dateNum: 31, hasGames: false, isToday: false, playingTeams: [] },
    ]
    const onSelect = vi.fn()
    const selector = (selectedDate: string, matchup = false) => createElement(DaySelector, { days, selectedDate, onSelect, compact: true, matchup })
    const theme = document.createElement('style')
    theme.textContent = themeVariablesCss()
    document.head.append(theme)
    const screen = render(selector(days[0].date))
    try {
        const game = screen.getByRole('button', { name: 'Wednesday, December 30' })
        const quiet = screen.getByRole('button', { name: 'Thursday, December 31, no games' })
        const tile = getComputedStyle(quiet).backgroundColor
        const circle = getComputedStyle(screen.getByText('30')).backgroundColor
        expect(game.getAttribute('aria-current')).toBe('date')
        fireEvent.click(quiet)
        expect(onSelect).toHaveBeenCalledExactlyOnceWith(days[1].date)
        for (const matchup of [false, true]) {
            screen.rerender(selector(days[1].date, matchup))
            expect(quiet.getAttribute('aria-current')).toBe('date')
            expect(game.hasAttribute('aria-current')).toBe(false)
            expect(quiet.children).toHaveLength(3)
            expect(getComputedStyle(quiet).backgroundColor).toBe(tile)
            const number = getComputedStyle(screen.getByText('31'))
            expect(number.backgroundColor).toBe(circle)
            expect(number.backgroundColor).not.toBe(getComputedStyle(screen.getByText('30')).backgroundColor)
            expect(number.width).toBe(`${componentTokens.daySelector.matchupNumberSize}px`)
            expect(number.height).toBe(number.width)
            expect(number.borderRadius).toBe('50%')
        }
    } finally {
        screen.unmount()
        theme.remove()
    }
})
