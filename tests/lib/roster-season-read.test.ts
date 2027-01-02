import { beforeEach, expect, it, vi } from 'vitest'
import { getRoster } from '@/lib/roster'
import { invalidateSeasonCache } from '@/lib/shared/season'

type Row = Record<string, unknown>
const state = vi.hoisted(() => ({ reads: [] as string[], current: true }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: (table: string) => {
    state.reads.push(table)
    const seasons: Row[] = [{ id: 'old', season_year: 2026, is_current: false }, { id: 'new', season_year: 2027, is_current: state.current }]
    let rows: Row[] = table === 'league_seasons' ? seasons : seasons.map(season => ({ id: `row-${season.id}`, member_id: 'member', league_season_id: season.id, league_id: 'league',
        'season.is_current': season.is_current, players: { id: 'player' } }))
    const query = {
        select: () => query, order: () => query, limit: () => query, in: () => query,
        eq: (key: string, value: unknown) => { rows = rows.filter(row => !(key in row) || row[key] === value); return query },
        maybeSingle: async () => ({ data: rows.at(-1) ?? null, error: null }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
    }
    return query
} } }))

beforeEach(() => { invalidateSeasonCache(); state.reads = []; state.current = true })

it('reads the current season\'s roster without asking for the season first', async () => {
    expect(await getRoster('member', 'league')).toEqual([{ id: 'row-new', league_season_id: 'new', league_id: 'league', 'season.is_current': true, players: { id: 'player' } }])
    expect(state.reads).toEqual(['roster_players'])
})

it('reads the latest season\'s roster when the league has no current season', async () => {
    state.current = false
    expect((await getRoster('member', 'league')).map(row => row.id)).toEqual(['row-new'])
})

it('reads the season it is given', async () => {
    expect((await getRoster('member', 'league', 'old')).map(row => row.id)).toEqual(['row-old'])
    expect(state.reads).toEqual(['roster_players'])
})
