// @vitest-environment happy-dom
import { render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { GameLogTable } from '@/components/player/GameLogTable'
import { summarizePlayerSeason } from '@/components/player/season-data'
import { seasonLine } from './season-fixtures'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))

it.each([false, true])('distinguishes missing saved game stats from reported zeros with compact=%s', compact => {
    const lines = [
        seasonLine({ id: 'missing', turnovers: null, three_pointers_made: null, three_pointers_attempted: null,
            field_goals_made: null, field_goals_attempted: null, free_throws_made: null, free_throws_attempted: null, plus_minus: null }),
        seasonLine({ id: 'zero', minutes_played: 21.67, points: 17, assists: 1, blocks: 0, personal_fouls: 1,
            turnovers: 0, three_pointers_made: 1, three_pointers_attempted: 2, field_goals_made: 8, field_goals_attempted: 11,
            free_throws_made: 0, free_throws_attempted: 0, plus_minus: 0, double_double: false }),
        seasonLine({ id: 'partial', three_pointers_made: 0, field_goals_made: null, free_throws_attempted: null }),
    ].map(line => ({ ...line, nba_games: { ...line.nba_games, id: line.id } }))
    const { games } = summarizePlayerSeason(lines, 'LAL', null)
    const { getByTestId } = render(<GameLogTable games={games} compact={compact} fantasyPointsMap={null}
        hasMore={false} loadingMore={false} onLoadMore={vi.fn()} />)
    const stats = (id: string) => Array.from(getByTestId(`game-log-row-${id}`).children, cell => cell.textContent)
        .slice(compact ? -2 : -5)
    expect(stats('missing')).toEqual(compact ? ['—', '—'] : ['—', '—', '—', '—', '—'])
    expect(stats('zero')).toEqual(compact ? ['1', '0'] : ['1', '0', '8-11', '0-0', '0'])
    expect(stats('partial')).toEqual(compact ? ['0', '3'] : ['0', '3', '—/16', '5/—', '+8'])
})
