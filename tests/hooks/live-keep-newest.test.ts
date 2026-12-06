import { describe, expect, it } from 'vitest'
import type { LiveSnapshot } from '@pancake/core'
import { keepNewestGames } from '@/hooks/use-public-live-snapshot'

const game = (id: string, away: string, home: string, updatedAt: number, score: number): LiveSnapshot['games'][number] =>
    ({ id, nbaId: null, espnId: null, status: 'InProgress', updatedAt, home: { team: home, score, players: [] }, away: { team: away, score: 0, players: [] } })
const snap = (capturedAt: number, games: LiveSnapshot['games']): LiveSnapshot => ({ version: 1, mode: 'public', date: '2026-11-02', capturedAt, games })

describe('keepNewestGames', () => {
    it('keeps a dropped game and never moves a game backwards', () => {
        const first = snap(100, [game('espn:1', 'OKC', 'CLE', 90, 61), game('espn:2', 'ATL', 'IND', 90, 54)])
        const second = snap(130, [game('0022', 'OKC', 'CLE', 80, 59)])
        const merged = keepNewestGames(first, second)!
        expect(merged.capturedAt).toBe(130)
        expect(merged.games.map(row => [row.home.team, row.home.score]).sort()).toEqual([['CLE', 61], ['IND', 54]])
    })

    it('keeps the last good feed when one check fails', () => {
        const first = snap(100, [game('espn:1', 'OKC', 'CLE', 90, 61)])
        expect(keepNewestGames(first, null)).toBe(first)
        expect(keepNewestGames(undefined, null)).toBeNull()
    })

    it('carries a dropped game forward with its last observation time', () => {
        const first = snap(100, [{ ...game('espn:1', 'OKC', 'CLE', 90, 61), observedAt: 40 }])
        const second = snap(130, [game('espn:2', 'ATL', 'IND', 90, 54)])
        const merged = keepNewestGames(first, second)!
        expect(merged.capturedAt).toBe(130)
        expect(merged.games.find(row => row.id === 'espn:1')).toMatchObject({ observedAt: 40, home: { score: 61 } })
        expect(merged.games.find(row => row.id === 'espn:2')).toMatchObject({ observedAt: 130 })
    })

    it('anchors carried games to the previous envelope when they have no observation time', () => {
        const first = snap(100, [game('espn:1', 'OKC', 'CLE', 90, 61)])
        expect(keepNewestGames(first, snap(160, []))!.games[0].observedAt).toBe(100)
    })

    it('refreshes only games actually re-observed in the next poll', () => {
        const first = snap(100, [{ ...game('espn:1', 'OKC', 'CLE', 90, 61), observedAt: 60 }])
        const same = snap(170, [{ ...game('espn:1', 'OKC', 'CLE', 90, 61), observedAt: 170 }])
        expect(keepNewestGames(first, same)!.games[0].observedAt).toBe(170)
        const older = snap(200, [game('espn:1', 'OKC', 'CLE', 80, 55)])
        expect(keepNewestGames(same, older)!.games[0]).toMatchObject({ observedAt: 170, home: { score: 61 } })
    })

    it('does not let a non-final row replace a final one', () => {
        const first = snap(100, [{ ...game('espn:1', 'OKC', 'CLE', 90, 61), status: 'Final' as const, observedAt: 95 }])
        const worse = snap(200, [{ ...game('espn:1', 'OKC', 'CLE', 120, 50), status: 'InProgress' as const }])
        expect(keepNewestGames(first, worse)!.games[0]).toMatchObject({ status: 'Final', home: { score: 61 }, observedAt: 95 })
    })
})
