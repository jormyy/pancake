import { describe, expect, it } from 'vitest'
import { keepNewestGames, liveSnapshotDates } from '@/hooks/use-public-live-snapshot'
import type { LiveSnapshot } from '@pancake/core'

const tipped = '2026-11-21T00:00:00Z'
const now = Date.parse('2026-11-21T01:00:00Z')
const game = (game_date: string, status: string, game_status_text: string | null, stats_synced_at: string | null = null) =>
    ({ nba_game_id: `002${game_date}`, game_date, game_time: tipped, status, game_status_text, stats_synced_at })

describe('public live snapshot dates', () => {
    it('polls only days with a game that can still change', () => {
        expect(liveSnapshotDates([
            game('2026-11-18', 'Scheduled', 'PPD - postponed'),
            game('2026-11-19', 'InProgress', 'Suspended'),
            game('2026-11-20', 'Scheduled', 'Cancelled'),
            game('2026-11-21', 'Final', 'Final', '2026-11-21T04:00:00Z'),
        ], '2026-11-21', now)).toBe('')
        expect(liveSnapshotDates([
            game('2026-11-19', 'Final', 'Final'),
            game('2026-11-20', 'InProgress', 'Q2 3:00'),
            game('2026-11-21', 'Scheduled', '7:00 pm ET'),
        ], '2026-11-21', now)).toBe('2026-11-19,2026-11-20,2026-11-21')
    })

    it('stops polling a game still scheduled six hours after tip-off', () => {
        const games = [game('2026-11-21', 'Scheduled', '7:00 pm ET')]
        const hour = 60 * 60_000
        expect(liveSnapshotDates(games, '2026-11-21', Date.parse(tipped) + 6 * hour - 1)).toBe('2026-11-21')
        expect(liveSnapshotDates(games, '2026-11-21', Date.parse(tipped) + 6 * hour)).toBe('')
    })
})

const snapshot = (capturedAt: number, games: { away: string; home: string; updatedAt: number; statusText: string }[]): LiveSnapshot => ({
    version: 1, mode: 'public', date: '2026-11-21', capturedAt,
    games: games.map(({ away, home, updatedAt, statusText }) => ({ id: `${away}@${home}`, nbaId: `${away}-${home}`, espnId: null,
        source: 'nba' as const, status: 'InProgress' as const, updatedAt, statusText,
        home: { team: home, score: 10, players: [] }, away: { team: away, score: 8, players: [] } })),
})

describe('newest per-game snapshot state', () => {
    it('never regresses or drops games when a snapshot arrives out of order', () => {
        const newest = snapshot(2000, [
            { away: 'BOS', home: 'NYK', updatedAt: 2000, statusText: 'Q1 8:42' },
            { away: 'LAL', home: 'GSW', updatedAt: 2000, statusText: 'Q2 3:00' },
        ])
        const older = snapshot(1000, [{ away: 'BOS', home: 'NYK', updatedAt: 1000, statusText: 'Q1 9:00' }])
        const merged = keepNewestGames(newest, older)!
        expect(merged.games.find(game => game.home.team === 'NYK')?.statusText).toBe('Q1 8:42')
        expect(merged.games.find(game => game.home.team === 'GSW')?.statusText).toBe('Q2 3:00')
        expect(merged.capturedAt).toBe(2000)
    })

    it('adopts newer game state without clobbering untouched games', () => {
        const previous = snapshot(2000, [{ away: 'BOS', home: 'NYK', updatedAt: 2000, statusText: 'Q1 8:42' }])
        const next = snapshot(3000, [
            { away: 'BOS', home: 'NYK', updatedAt: 3000, statusText: 'Q1 7:10' },
            { away: 'LAL', home: 'GSW', updatedAt: 3000, statusText: 'Q2 3:00' },
        ])
        const merged = keepNewestGames(previous, next)!
        expect(merged.games.find(game => game.home.team === 'NYK')?.statusText).toBe('Q1 7:10')
        expect(merged.games.find(game => game.home.team === 'GSW')?.statusText).toBe('Q2 3:00')
        expect(merged.capturedAt).toBe(3000)
    })
})
