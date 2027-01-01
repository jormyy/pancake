// @vitest-environment happy-dom
import React from 'react'
import { act, render, renderHook, type RenderResult } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDynastyRankings } from '@/hooks/use-dynasty-rankings'
import { valueDynastyRankingAsset } from '@/lib/dynasty-ranking-values'
import { clearScreenViews, saveScreenView } from '@/lib/cache/screen-cache'

vi.mock('@/lib/dynasty-ranking-values', { spy: true })

const mocks = vi.hoisted(() => ({
    getCurrentSeason: vi.fn(),
    getDynastyDecisionInputs: vi.fn(),
    getUnmatchedRookieRankings: vi.fn(),
    getDynastyPickValues: vi.fn(),
    readPersistentCache: vi.fn(),
    writePersistentCache: vi.fn(),
}))

vi.mock('@/lib/navigation', () => ({ useFocusEffect: vi.fn() }))
vi.mock('@/lib/shared/season', () => ({
    getCurrentSeason: mocks.getCurrentSeason,
    currentSeasonYear: () => 2026,
}))
vi.mock('@/lib/persistent-cache', () => ({
    readPersistentCache: mocks.readPersistentCache,
    writePersistentCache: mocks.writePersistentCache,
}))
vi.mock('@/lib/dynasty-decisions', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/dynasty-decisions')>()
    return {
        ...actual,
        getDynastyDecisionInputs: mocks.getDynastyDecisionInputs,
        getUnmatchedRookieRankings: mocks.getUnmatchedRookieRankings,
        getDynastyPickValues: mocks.getDynastyPickValues,
    }
})
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: vi.fn() } }))


const deferred = <Value,>() => {
    let resolve!: (value: Value) => void
    let reject!: (cause: unknown) => void
    const promise = new Promise<Value>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}

const scoringSettings = { points: 1 }
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const decisionRow = (leagueId: string, overrides: Record<string, unknown> = {}) => ({
    player_id: `player-${leagueId}`, display_name: `Player ${leagueId}`, age: 24,
    five_year_rank: 8, rank_change: 1, injury_status: null, avg_fantasy_points: 42,
    projection_fantasy_points: 44, years_exp: 3, ranking_source: 'rankings',
    ranking_fetched_at: null, projection_source: 'projections', projection_fetched_at: null,
    nba_team: 'LAL', position: 'G', eligible_positions: ['G'], games_played: 50,
    avg_three_pointers_made: 2, avg_points: 20, avg_rebounds: 5, avg_assists: 5,
    avg_steals: 1, avg_blocks: 1, avg_turnovers: 2, headshot_url: null, nba_id: null,
    three_year_rank: null, rookie_rank: null,
    ...overrides,
})

beforeEach(() => {
    vi.clearAllMocks()
    mocks.readPersistentCache.mockReturnValue(null)
    mocks.getUnmatchedRookieRankings.mockResolvedValue([])
    mocks.getDynastyPickValues.mockResolvedValue([])
})

describe('dynasty rankings identity', () => {
    it('restores the rankings view and query on a mounted membership switch', () => {
        const { result, rerender, unmount } = renderHook((memberId: string) => useDynastyRankings({
            userId: 'user', memberId, leagueId: 'league', scoringSettings, teamCount: 12, enabled: false,
        }), { initialProps: 'first' })
        const selection = () => [result.current.view, result.current.query]
        act(() => { result.current.setView('three-year'); result.current.setQuery('Alpha') })
        rerender('second')
        const initial = selection()
        act(() => { result.current.setView('rookies-picks'); result.current.setQuery('Beta') })
        rerender('first')
        const first = selection()
        rerender('second')
        const second = selection()
        unmount()
        expect([initial, first, second]).toEqual([['five-year', ''], ['three-year', 'Alpha'], ['rookies-picks', 'Beta']])
    })

    it('filters picks and rookies without revaluing the pool or changing fallback ranks', async () => {
        mocks.getCurrentSeason.mockResolvedValue({ seasonYear: 2027 })
        mocks.getDynastyDecisionInputs.mockResolvedValue([
            decisionRow('published', { rookie_rank: 1 }), decisionRow('rookie', { years_exp: 0 }),
        ])
        const { result, unmount } = renderHook(() => useDynastyRankings({
            userId: 'user', memberId: 'rookie-search', leagueId: 'league', scoringSettings, teamCount: 12,
        }))
        await act(async () => result.current.setView('rookies-picks'))
        const full = result.current.players
        expect(full).toHaveLength(14)
        expect(valueDynastyRankingAsset).toHaveBeenCalled()
        vi.mocked(valueDynastyRankingAsset).mockClear()
        for (const name of ['2029 Round 4', 'Player rookie']) {
            const index = full.findIndex(row => row.displayName === name)
            expect(index).toBeGreaterThan(0)
            act(() => result.current.setQuery(name))
            expect.soft(result.current.players.map(row => row.dynastyRank)).toEqual([index + 1])
        }
        expect(valueDynastyRankingAsset).not.toHaveBeenCalled()
        unmount()
    })

    it('values current-year rookie picks with the original curve without stored trade bands', async () => {
        mocks.getCurrentSeason.mockResolvedValue({ seasonYear: 2026 })
        mocks.getDynastyDecisionInputs.mockResolvedValue([])
        let latest!: ReturnType<typeof useDynastyRankings>
        const Probe = () => {
            latest = useDynastyRankings({
                userId: 'user', memberId: 'member', leagueId: 'league', scoringSettings, teamCount: 12,
            })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)); await flush() })
        await act(async () => { latest.setView('rookies-picks'); await flush() })
        const pick = latest.players.find(player => player.displayName === '2026 Round 1')
        expect(pick?.strategyValues).toEqual({ overall: 619, contend: 508, rebuild: 705 })
        expect(pick?.valueRange).toEqual({ low: 441, high: 796 })
        expect(latest.players.filter(player => player.isDraftPick)).toHaveLength(12)
        expect(latest.players.every(player => (player.selectedValue ?? 0) > 0)).toBe(true)
        expect(mocks.getDynastyPickValues).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })

    it('keeps unmatched published rookies in the rookie view', async () => {
        mocks.getCurrentSeason.mockResolvedValue({ seasonYear: 2026 })
        mocks.getDynastyDecisionInputs.mockResolvedValue([])
        mocks.getUnmatchedRookieRankings.mockResolvedValue([
            {
                id: 'rookie-46', source_rank: 46, source_player_name: 'Michael Ajayi', source_team: null,
                source_positions: [], age: 22, fetched_at: '2026-08-17T00:00:00Z',
            },
            {
                id: 'rookie-49', source_rank: 49, source_player_name: 'Nick Boyd', source_team: null,
                source_positions: [], age: 23, fetched_at: '2026-08-17T00:00:00Z',
            },
            {
                id: 'rookie-52', source_rank: 52, source_player_name: 'Aaron Nkrumah', source_team: null,
                source_positions: [], age: 20, fetched_at: '2026-08-17T00:00:00Z',
            },
        ])
        let latest!: ReturnType<typeof useDynastyRankings>
        const Probe = () => {
            latest = useDynastyRankings({
                userId: 'user', memberId: 'member', leagueId: 'league', scoringSettings, teamCount: 12,
            })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)); await flush() })
        await act(async () => { latest.setView('rookies-picks'); await flush() })

        expect(latest.players.filter((player) => !player.isDraftPick).map((player) => player.displayName)).toEqual([
            'Michael Ajayi', 'Nick Boyd', 'Aaron Nkrumah',
        ])
        await act(async () => { renderer.unmount() })
    })

    it.each([2026, 2027])('reads the last known season beside its check, and shows only the checked season (%i)', async checkedYear => {
        const memberId = `early-${checkedYear}`
        clearScreenViews()
        saveScreenView({ screen: 'players', accountId: 'user', leagueId: 'league', memberId, seasonId: null }, { context: { leagueId: 'league', memberId, seasonYear: 2026 }, players: [] }, '1')
        const season = deferred<{ seasonYear: number }>()
        mocks.getCurrentSeason.mockReturnValue(season.promise)
        mocks.getDynastyDecisionInputs.mockImplementation(async ({ seasonYear }: { seasonYear: number }) => [decisionRow(String(seasonYear))])
        const { result, unmount } = renderHook(() => useDynastyRankings({ userId: 'user', memberId, leagueId: 'league', scoringSettings, teamCount: 12 }))
        await act(flush)
        expect(mocks.getDynastyDecisionInputs.mock.calls.map(([args]) => args.seasonYear)).toEqual([2026])
        expect(result.current).toMatchObject({ players: [], loading: true })
        await act(async () => { season.resolve({ seasonYear: checkedYear }); await flush() })
        expect(result.current.players.map(row => row.displayName)).toEqual([`Player ${checkedYear}`])
        expect(mocks.getDynastyDecisionInputs.mock.calls.map(([args]) => args.seasonYear)).toEqual([...new Set([2026, checkedYear])])
        unmount()
        clearScreenViews()
    })

    it('hides prior-league rows before the next season lookup settles', async () => {
        const secondSeason = deferred<{ seasonYear: number }>()
        mocks.getCurrentSeason.mockImplementation((leagueId: string) => leagueId === 'league-a'
            ? Promise.resolve({ seasonYear: 2042 })
            : secondSeason.promise)
        mocks.getDynastyDecisionInputs.mockImplementation(({ leagueId }: { leagueId: string }) =>
            Promise.resolve([decisionRow(leagueId)]))
        let latest!: ReturnType<typeof useDynastyRankings>
        const Probe = ({ leagueId }: { leagueId: string }) => {
            latest = useDynastyRankings({
                userId: 'user', memberId: `member-${leagueId}`, leagueId,
                scoringSettings, teamCount: 12,
            })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe, { leagueId: 'league-a' })); await flush() })
        expect(latest.players.map((player) => player.displayName)).toEqual(['Player league-a'])

        await act(async () => { renderer.rerender(React.createElement(Probe, { leagueId: 'league-b' })) })
        expect(latest.players).toEqual([])
        await act(async () => { secondSeason.resolve({ seasonYear: 2050 }); await secondSeason.promise; await flush() })
        expect(latest.players.map((player) => player.displayName)).toEqual(['Player league-b'])
        await act(async () => { renderer.unmount() })
    })

    it('keeps prior-league rows hidden when the next season lookup fails', async () => {
        const secondSeason = deferred<{ seasonYear: number }>()
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        mocks.getCurrentSeason.mockImplementation((leagueId: string) => leagueId === 'league-a'
            ? Promise.resolve({ seasonYear: 2042 })
            : secondSeason.promise)
        mocks.getDynastyDecisionInputs.mockResolvedValue([decisionRow('league-a')])
        let latest!: ReturnType<typeof useDynastyRankings>
        const Probe = ({ leagueId }: { leagueId: string }) => {
            latest = useDynastyRankings({
                userId: 'user', memberId: `member-${leagueId}`, leagueId,
                scoringSettings, teamCount: 12,
            })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe, { leagueId: 'league-a' })); await flush() })
        await act(async () => { renderer.rerender(React.createElement(Probe, { leagueId: 'league-b' })) })
        await act(async () => { secondSeason.reject(new Error('season failed')); try { await secondSeason.promise } catch {} })

        expect(latest.players).toEqual([])
        expect(latest.error?.message).toBe('season failed')
        await act(async () => { renderer.unmount() })
        consoleError.mockRestore()
    })
})
