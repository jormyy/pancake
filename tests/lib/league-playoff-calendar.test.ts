import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getLeaguePlayoffCalendar } from '@/lib/league'

const server = vi.hoisted(() => ({ season: 2027, asked: [] as string[], answerSeason: () => {} }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: (table: string) => ({ select: () => ({ eq: (_: string, value: unknown) => table === 'league_seasons'
    ? { eq: () => ({ maybeSingle: () => new Promise(resolve => {
        server.asked.push('season')
        server.answerSeason = () => resolve({ data: { season_year: server.season, skipped_weeks: [17] }, error: null })
    }) }) }
    : { order: async () => { server.asked.push(`weeks ${value}`); return { data: [{ week_number: Number(value) - 2000, week_start: '', week_end: '' }], error: null } } } }) }) } }))

beforeEach(() => { vi.useFakeTimers({ now: new Date('2027-01-01T18:00:00Z') }); server.asked = [] })
afterEach(() => { vi.useRealTimers() })

it('asks for this season\'s weeks without waiting for the league\'s season', async () => {
    server.season = 2027
    const calendar = getLeaguePlayoffCalendar('league')
    await vi.advanceTimersByTimeAsync(0)
    expect(server.asked).toEqual(['season', 'weeks 2027'])
    server.answerSeason()
    expect(await calendar).toMatchObject({ seasonYear: 2027, skippedWeeks: [17], weeks: [27] })
    expect(server.asked).toHaveLength(2)
})

it('returns the league\'s own weeks when it is in another season', async () => {
    server.season = 2026
    const calendar = getLeaguePlayoffCalendar('league')
    await vi.advanceTimersByTimeAsync(0)
    server.answerSeason()
    expect(await calendar).toMatchObject({ seasonYear: 2026, weeks: [26] })
})
