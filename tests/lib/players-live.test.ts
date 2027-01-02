import { describe, expect, it, vi } from 'vitest'
import { applyVisiblePlayerTotals, type VisiblePlayerTotals } from '@/lib/players'
import { playerRow } from '../helpers/fixtures'
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: vi.fn() } }))
const row = (overrides: Partial<VisiblePlayerTotals> = {}): VisiblePlayerTotals => ({
    player_id: 'player-a', rounded_fantasy_average: null, game_status: 'Scheduled', game_time: '2026-10-24T20:00:00Z', started_at: null,
    totals: { games_played: 2, points: 41, points_count: 2, rebounds: 20, rebounds_count: 2,
        double_double: 2, triple_double: 1, field_goals_attempted: 30, minutes_played: 65.5, minutes_played_count: 2 }, ...overrides,
})
describe('visible player display', () => {
    it('scores exact totals, shooting penalties and bonus counts before dividing', () => {
        const result = applyVisiblePlayerTotals(playerRow(), row(), { points: 1, rebounds: 1.2, double_double: 2, triple_double: 3, field_goals_attempted: -0.5 })
        expect(result.avg_fantasy_points).toBe(28.5)
        expect(result.avg_points).toBe(20.5)
        expect(result.avg_minutes_played).toBe(32.75)
        expect(result.avg_assists).toBeNull()
    })
    it('uses the server rounding result for coefficients beyond two decimals', () => {
        expect(applyVisiblePlayerTotals(playerRow(), row({ rounded_fantasy_average: 6.83 }), { points: 0.333 }).avg_fantasy_points).toBe(6.83)
    })
    it('keeps missing FP unknown when league scoring has not loaded', () => {
        expect(applyVisiblePlayerTotals(playerRow(), row(), null).avg_fantasy_points).toBeNull()
        expect(applyVisiblePlayerTotals(playerRow(), row({ totals: {} }), { points: 1 }).avg_points).toBeNull()
    })
    it('drops the live label from a game still scheduled six hours after it should have started', () => {
        const live = (now: string, started_at: string | null = null) => applyVisiblePlayerTotals(playerRow(), row({ started_at }), {}, Date.parse(now)).playing_now
        expect(live('2026-10-25T01:59:59Z')).toBe(true)
        expect(live('2026-10-25T02:00:00Z')).toBe(false)
        // A late start counts from when the game began.
        expect(live('2026-10-25T02:00:00Z', '2026-10-24T21:00:00Z')).toBe(true)
    })
    it('starts the live label at tipoff and removes it when the game ends or no game is available', () => {
        expect(applyVisiblePlayerTotals(playerRow(), row(), {}, Date.parse('2026-10-24T19:59:59Z')).playing_now).toBe(false)
        expect(applyVisiblePlayerTotals(playerRow(), row(), {}, Date.parse('2026-10-24T20:00:00Z')).playing_now).toBe(true)
        for (const status of ['Final', null]) expect(applyVisiblePlayerTotals(playerRow(), row({ game_status: status }), {}, Date.parse('2026-10-24T22:00:00Z')).playing_now).toBe(false)
    })
})
