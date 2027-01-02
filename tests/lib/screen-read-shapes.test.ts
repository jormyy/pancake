import { expect, it, vi } from 'vitest'
import { rosterViewData, type TradeBlockView } from '@/lib/cache/view-types'
import { getPlayerCompareCoverage } from '@/lib/players'

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: mocks }))

it('reads compare coverage as one counted row per season, with zeros for a season without games', async () => {
    mocks.rpc.mockResolvedValue({ data: [{ season_year: 2027, first_recorded: '2026-10-20', last_recorded: '2026-12-31', recorded_games: 480, scheduled_games: 1230 }], error: null })
    expect(await getPlayerCompareCoverage([2027, 2026, 2027])).toEqual([
        { seasonYear: 2027, firstRecorded: '2026-10-20', lastRecorded: '2026-12-31', recordedGames: 480, scheduledGames: 1230 },
        { seasonYear: 2026, firstRecorded: null, lastRecorded: null, recordedGames: 0, scheduledGames: 0 },
    ])
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('get_player_compare_coverage', { p_season_years: [2027, 2026] })
})

it('takes the listed players averages from the items beside an empty block', () => {
    const view = { block: [], avgMap: {}, avgStatsMap: {}, items: [{ asset: { kind: 'player', playerId: 'p', avgFantasyPoints: 37, avgMinutesPlayed: 24 } }] } as unknown as TradeBlockView
    const data = rosterViewData(view)
    expect(data.avgMap.get('p')).toBe(37)
    expect(data.avgStatsMap.get('p')?.avg_minutes_played).toBe(24)
})
