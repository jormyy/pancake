// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { usePublicLiveSnapshot } from '@/hooks/use-public-live-snapshot'
import type { LiveViewGame } from '@/lib/cache/view-types'

afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
})

it('keeps live games through a cold day switch when the new poller first receives an older partial score', async () => {
    // The October 29 CLE–ATL summary trails the live-espn scoreboard at the same stat revision.
    const date = '2026-10-29'
    const capturedAt = Date.parse('2026-10-30T01:00:50Z')
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(capturedAt)
    const atlanta = {
        id: '401909893', nbaId: '0022600144', espnId: '401909893', status: 'InProgress',
        updatedAt: Date.parse('2026-10-30T00:59:58Z'), period: 2, clock: 'PT2M18S',
        home: { team: 'ATL', score: 39, players: [] }, away: { team: 'CLE', score: 37, players: [] },
    }
    const newOrleans = {
        id: '401909894', nbaId: null, espnId: '401909894', status: 'InProgress', updatedAt: capturedAt,
        home: { team: 'NO', score: 45, players: [] }, away: { team: 'SAC', score: 47, players: [] },
    }
    const feed = { version: 1, date, capturedAt, mode: 'public', games: [atlanta, newOrleans] }
    const fetch = vi.fn()
        .mockResolvedValueOnce(Response.json(feed))
        .mockResolvedValueOnce(Response.json({ ...feed, capturedAt: capturedAt - 10_000, games: [{ ...atlanta, clock: 'PT2M31S' }] }))
        .mockResolvedValueOnce(Response.json({ ...feed, mode: 'database', games: [] }))
    vi.stubGlobal('fetch', fetch)
    const games = [{ game_date: date, nba_game_id: atlanta.nbaId, game_time: null, status: atlanta.status }]
    const { result, rerender, unmount } = renderHook((rows: LiveViewGame[]) =>
        usePublicLiveSnapshot(rows.length ? date : '2026-10-30', rows, rows.length > 0), { initialProps: games })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(result.current.snapshot?.games).toHaveLength(2)
    rerender([])
    expect(result.current.snapshots).toEqual([])
    rerender(games)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(result.current.snapshot).toMatchObject({ capturedAt, games: [
        { clock: 'PT2M18S', home: { score: 39 } }, { away: { team: 'SAC', score: 47 } },
    ] })
    rerender([])
    rerender(games)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(result.current.snapshot).toMatchObject({ mode: 'database', games: [] })
    unmount()
})
