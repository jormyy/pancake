import { beforeEach, expect, it, vi } from 'vitest'
import { getMyDynastyNewsPlayerIds } from '@/lib/dynasty'

const mocks = vi.hoisted(() => ({ query: vi.fn(), season: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: {
    from: (table: string) => {
        const rows = mocks.query()
        const result = rows(table)
        const chain: Record<string, unknown> = {}
        chain.select = () => chain
        chain.eq = () => chain
        chain.in = () => chain
        chain.order = () => chain
        chain.limit = () => Promise.resolve(result)
        chain.then = (resolve: (value: unknown) => void) => resolve(result)
        return chain
    },
} }))
vi.mock('@/lib/shared/season', () => ({ getActiveSeasonId: mocks.season }))

beforeEach(() => {
    vi.clearAllMocks()
    mocks.season.mockResolvedValue('season')
})

it('deduplicates roster player ids for the active season', async () => {
    mocks.query.mockReturnValue(() => ({ data: [{ player_id: 'a' }, { player_id: 'a' }, { player_id: 'b' }, { player_id: null }], error: null }))
    await expect(getMyDynastyNewsPlayerIds('member', 'league')).resolves.toEqual(['a', 'b'])
    expect(mocks.season).toHaveBeenCalledWith('league')
})
