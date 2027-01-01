// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createContext, useContext } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DynastyHub } from '@/components/dynasty/DynastyHub'

const Member = createContext('mine')
const api = vi.hoisted(() => ({
    members: vi.fn(), forecast: vi.fn(), stories: vi.fn(), roster: vi.fn(),
}))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({ current: { id: useContext(Member) }, currentLeague: { id: 'league' } }),
}))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/league', () => ({ getLeagueMembers: api.members }))
vi.mock('@/lib/dynasty', () => ({ getDynastyNews: api.stories, getMyDynastyNewsPlayerIds: api.roster }))
vi.mock('@/lib/shared/season', () => ({ currentSeasonYear: () => 2026, getCurrentSeason: async () => ({ id: 'active', seasonYear: 2028 }) }))
vi.mock('@/lib/dynasty-decisions', async original => ({
    ...await original<typeof import('@/lib/dynasty-decisions')>(),
    getDynastyDecisionInputs: api.forecast, getUnmatchedRookieRankings: async () => [],
}))

const interrupted = new Error('interrupted')
const newsRetry = 'Failed to load news. Tap to retry.'
const click = async (label: string) => act(async () => { fireEvent.click(screen.getByLabelText(label)) })
async function open(section: 'rankings' | 'news') {
    await act(async () => { render(<MemoryRouter><DynastyHub section={section} /></MemoryRouter>) })
}

beforeEach(() => {
    const report = console.error
    vi.spyOn(console, 'error').mockImplementation((...args) => { if (args[0] !== interrupted) report(...args) })
    api.members.mockReset().mockResolvedValue([{ id: 'mine', team_name: 'Stars' }])
    api.forecast.mockReset().mockResolvedValue([])
    api.stories.mockReset().mockResolvedValue([{ id: 'one', title: 'Report', playerId: 'rostered' }])
    api.roster.mockReset().mockResolvedValue(['rostered'])
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('retries the failed league filter together with rankings for the current season', async () => {
    api.members.mockRejectedValueOnce(interrupted).mockRejectedValueOnce(interrupted)
    api.forecast.mockRejectedValueOnce(interrupted)
    await open('rankings')
    await click('Retry rankings')
    expect(api.members).toHaveBeenCalledTimes(2)
    await click('Rankings could not refresh. Tap to retry.')
    expect(api.forecast).toHaveBeenCalledTimes(2)
    expect(api.forecast).toHaveBeenLastCalledWith(expect.objectContaining({ leagueId: 'league', memberId: 'mine', seasonYear: 2028 }))
    expect(api.members.mock.calls).toEqual(Array(3).fill(['league']))
    await click('League team: All teams')
    expect(screen.getByText('Stars (you)')).toBeTruthy()
})

it('retries ownership with the feed, then only the failed lookup if the articles recovered first', async () => {
    api.stories.mockRejectedValueOnce(interrupted)
    api.roster.mockRejectedValueOnce(interrupted).mockRejectedValueOnce(interrupted)
    await open('news')
    await click(newsRetry)
    expect(screen.getByText('Report')).toBeTruthy()
    await click(newsRetry)
    expect(api.stories).toHaveBeenCalledTimes(2)
    expect(api.roster.mock.calls).toEqual(Array(3).fill(['mine', 'league']))
    expect(screen.getByLabelText('Report. Your team.')).toBeTruthy()
})

it('ignores an older membership’s retry when its roster arrives last', async () => {
    const late = Promise.withResolvers<string[]>()
    api.roster.mockRejectedValueOnce(interrupted).mockReturnValueOnce(late.promise).mockResolvedValue([])
    const page = (member: string) => <MemoryRouter><Member.Provider value={member}><DynastyHub section="news" /></Member.Provider></MemoryRouter>
    const view = render(page('mine'))
    await act(async () => {})
    await click(newsRetry)
    await act(async () => { view.rerender(page('other')) })
    await act(async () => { late.resolve(['rostered']) })
    expect(api.roster.mock.calls).toEqual([['mine', 'league'], ['mine', 'league'], ['other', 'league']])
    expect(screen.getByLabelText('Report')).toBeTruthy()
    expect(screen.queryByLabelText('Your team')).toBeNull()
})
