import { beforeEach, expect, it, vi } from 'vitest'
import { getDynastyDecisionInputs } from '@/lib/dynasty-decisions'
import { getPlayerRowMetadata } from '@/lib/players'

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), select: vi.fn(), in: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: mocks }))
beforeEach(() => {
    mocks.rpc.mockReset()
    mocks.from.mockReset().mockReturnValue({ select: mocks.select })
    mocks.select.mockReset().mockReturnValue({ in: mocks.in })
    mocks.in.mockReset().mockResolvedValue({ data: [{ id: 'player', nba_team: 'BOS', years_exp: 2, career_regular_season_games: 64, injury_status: 'Out' }], error: null })
})

it('carries the stored career count into the dynasty row without a second player read', async () => {
    mocks.rpc.mockResolvedValue({ data: [{ player_id: 'player', display_name: 'Player', years_exp: 2, career_regular_season_games: 64 }], error: null })
    const rows = await getDynastyDecisionInputs({ leagueId: 'league', memberId: 'member', seasonYear: 2027 })
    expect(rows[0].career_regular_season_games).toBe(64)
    expect(mocks.from).not.toHaveBeenCalled()
})

it('loads a full rankings page without exceeding the metadata request limit', async () => {
    const ids = Array.from({ length: 600 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`)
    mocks.in.mockImplementation(async (_column: string, values: string[]) => {
        if (values.length > 100) return { data: null, error: new TypeError('Load failed') }
        return { data: values.map(id => ({ id, career_regular_season_games: 64 })), error: null }
    })
    const rows = await getPlayerRowMetadata(ids)
    expect(rows.size).toBe(600)
    expect([...rows.values()].every(row => row.career_regular_season_games === 64)).toBe(true)
    expect(mocks.in).toHaveBeenCalledTimes(6)
})

it('asks for every metadata page at once', async () => {
    const pages = Promise.withResolvers<void>()
    const ids = Array.from({ length: 600 }, (_, index) => String(index))
    mocks.in.mockImplementation(async (_column: string, values: string[]) => { await pages.promise; return { data: values.map(id => ({ id, career_regular_season_games: Number(id) })), error: null } })
    const read = getPlayerRowMetadata(ids)
    await vi.waitFor(() => expect(mocks.in).toHaveBeenCalledTimes(6))
    pages.resolve()
    const rows = await read
    expect(ids.map(id => rows.get(id)?.career_regular_season_games)).toEqual(ids.map(Number))
})
