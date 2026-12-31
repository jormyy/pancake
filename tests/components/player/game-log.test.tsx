// @vitest-environment happy-dom
import { fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { GameLogTable } from '@/components/player/GameLogTable'
import { summarizePlayerSeason } from '@/components/player/season-data'
import { seasonLine } from './season-fixtures'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))

it.each([false, true])('distinguishes missing saved game stats from reported zeros with compact=%s', compact => {
    const lines = [
        seasonLine({ id: 'missing', steals: null, blocks: null, turnovers: null, three_pointers_made: null, three_pointers_attempted: null,
            field_goals_made: null, field_goals_attempted: null, free_throws_made: null, free_throws_attempted: null, plus_minus: null }),
        seasonLine({ id: 'zero', minutes_played: 21.67, points: 17, assists: 1, steals: 0, blocks: 0, personal_fouls: 1,
            turnovers: 0, three_pointers_made: 1, three_pointers_attempted: 2, field_goals_made: 8, field_goals_attempted: 11,
            free_throws_made: 0, free_throws_attempted: 0, plus_minus: 0, double_double: false }),
        seasonLine({ id: 'partial', steals: null, blocks: 0, three_pointers_made: 0, field_goals_made: null, free_throws_attempted: null }),
        seasonLine({ id: 'partial-blocks', steals: 0, blocks: null, three_pointers_made: 2 }),
        seasonLine({ id: 'recorded', steals: 2, blocks: 1 }),
    ].map(line => ({ ...line, nba_games: { ...line.nba_games, id: line.id } }))
    const { games, averages, fantasyPointsMap, avgFantasyPoints } = summarizePlayerSeason(lines, 'LAL', {
        points: 1, rebounds: 1, assists: 1, steals: 3, blocks: 3, turnovers: -1, three_pointers_made: 1,
    })
    const { getByTestId } = render(<GameLogTable games={games} compact={compact} fantasyPointsMap={fantasyPointsMap}
        hasMore={false} loadingMore={false} onLoadMore={vi.fn()} />)
    const stats = (id: string) => Array.from(getByTestId(`game-log-row-${id}`).children, cell => cell.textContent)
        .slice(compact ? -4 : -7)
    expect(stats('missing')).toEqual(compact ? ['—', '—', '—', '—'] : ['—', '—', '—', '—', '—', '—', '—'])
    expect(stats('zero')).toEqual(compact ? ['0', '0', '1', '0'] : ['0', '0', '1', '0', '8-11', '0-0', '0'])
    expect(stats('partial')).toEqual(compact ? ['—', '0', '0', '3'] : ['—', '0', '0', '3', '—/16', '5/—', '+8'])
    expect(stats('partial-blocks')).toEqual(compact ? ['0', '—', '2', '3'] : ['0', '—', '2', '3', '8-16', '5-6', '+8'])
    expect(fantasyPointsMap?.get('missing')).toBe(42)
    expect(fantasyPointsMap?.get('zero')).toBe(27)
    expect(fantasyPointsMap?.get('partial')).toBe(39)
    expect(fantasyPointsMap?.get('partial-blocks')).toBe(41)
    expect(fantasyPointsMap?.get('recorded')).toBe(51)
    expect(averages?.avgSteals).toBe(0.4)
    expect(averages?.avgBlocks).toBe(0.2)
    expect(avgFantasyPoints).toBe(40)
})

it('opens the phone Full grid box score with partial shooting, signed plus/minus and no invented fantasy points', () => {
    const { games } = summarizePlayerSeason([seasonLine({ field_goals_made: null, plus_minus: -4 })], 'LAL', null)
    const view = render(<GameLogTable games={games} compact fantasyPointsMap={null}
        hasMore={false} loadingMore={false} onLoadMore={vi.fn()} />)
    const row = view.getByRole('button', { name: /Oct 23 vs BOS.*box score/i })
    expect(row.textContent).not.toContain('—/16')
    fireEvent.click(row)
    const dialog = view.getByRole('dialog', { name: 'Oct 23 vs BOS' })
    expect(dialog.textContent).toContain('—/16')
    expect(dialog.textContent).toContain('5-6')
    expect(dialog.textContent).toContain('-4')
    expect(dialog.textContent).not.toContain('FP')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(view.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(row)
})

it('keeps the end of a complete game log on reconnect but still reports a failed refresh', () => {
    const { games } = summarizePlayerSeason([seasonLine()], 'LAL', null)
    const props = { games, fantasyPointsMap: null, hasMore: false, loadingMore: false, onLoadMore: vi.fn() }
    const view = render(<GameLogTable {...props} />)
    const end = view.getByText('All games shown.')
    view.rerender(<GameLogTable {...props} loading loadingMore />)
    expect(view.getByText('All games shown.')).toBe(end)
    expect(end.closest('[aria-busy="true"]')).not.toBeNull()
    view.rerender(<GameLogTable {...props} error="Connection lost" onRetry={vi.fn()} />)
    expect(view.getByRole('button', { name: 'Retry recent games' })).toBeTruthy()
    expect(view.queryByText('All games shown.')).toBeNull()
})

it('lets a keyboard reader continue at the first game revealed by Show all and Load more', () => {
    const lines = ['23', '25', '28'].map(day => {
        const line = seasonLine({ id: day })
        return { ...line, nba_games: { ...line.nba_games, id: day, game_date: `2026-10-${day}` } }
    })
    const { games } = summarizePlayerSeason(lines, 'LAL', null)
    const props = { games: games.slice(0, 2), fantasyPointsMap: null, hasMore: true, loadingMore: false, onLoadMore: vi.fn() }
    const view = render(<GameLogTable {...props} previewCount={1} onShowAll={vi.fn()} />)
    const reveal = view.getByRole('button', { name: 'Show all games' })
    reveal.focus()
    fireEvent.click(reveal)
    view.rerender(<GameLogTable {...props} />)
    expect(document.activeElement).toBe(view.getByRole('button', { name: /Oct 25 vs BOS/ }))
    const more = view.getByRole('button', { name: 'Load more games' })
    more.focus()
    fireEvent.click(more)
    view.rerender(<GameLogTable {...props} loadingMore />)
    view.rerender(<GameLogTable {...props} games={games} hasMore={false} />)
    expect(document.activeElement).toBe(view.getByRole('button', { name: /Oct 23 vs BOS/ }))
})
