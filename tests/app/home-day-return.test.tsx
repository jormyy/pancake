// @vitest-environment happy-dom
import { boundary } from '../helpers/screen-view-boundary'
import { homePayload } from '../helpers/home-view-fixture'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => {
    const league = { id: 'league', status: 'active' }
    const current = { id: 'member', leagues: league }
    return { useLeagueContext: () => ({ memberships: [current], current, currentLeague: league, membershipValidated: true }) }
})

const day = (date: string, label: string, isToday = false) => ({
    date, dayLabel: label, dateNum: Number(date.slice(-2)), hasGames: false, isToday, playingTeams: [],
})
const weekDays = [day('2026-10-26', 'M'), day('2026-10-27', 'T', true), day('2026-10-28', 'W')]

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-27T14:00:00Z') })
    boundary.read.mockImplementation(async ({ params }) => {
        const view = homePayload(String(params.date))
        return { ...view, weekDays, matchup: { ...view.matchup, id: params.matchupId ?? 'mine' } }
    })
})
afterEach(() => { vi.useRealTimers() })

const shownDay = async (name: RegExp) => expect((await screen.findByRole('button', { name })).getAttribute('aria-current')).toBe('date')

async function open(path: string) {
    vi.doUnmock('@/lib/navigation')
    const { KeptTabs } = await import('@/components/navigation/KeptTabs')
    const { default: Home } = await import('@/app/(tabs)/index')
    const { default: Matchup } = await import('@/components/screens/modals/matchup')
    const router = createMemoryRouter([
        { element: <KeptTabs />, children: [{ path: '/', element: <Home /> }] },
        { path: '/matchup', element: <Matchup /> },
        { path: '/player/:id', element: <main>Player stats</main> },
    ], { initialEntries: [path] })
    return { router, view: render(<RouterProvider router={router} useTransitions={false} />) }
}

// Player, timeline and matchup pages sit outside the tabs, so opening one unmounts the page below it.
it.each(['/', '/matchup?matchupId=other'])('returns to the day left on %s, and opens a new visit on today', async path => {
    const { router, view } = await open(path)
    await shownDay(/Tuesday, October 27/)
    fireEvent.click(screen.getByRole('button', { name: /Wednesday, October 28/ }))
    await shownDay(/Wednesday, October 28/)
    await act(() => router.navigate('/player/player-a'))
    expect(screen.getByText('Player stats')).toBeTruthy()
    await act(() => router.navigate(-1))
    await shownDay(/Wednesday, October 28/)
    await act(() => router.navigate('/player/player-a'))
    await act(() => router.navigate(path))
    await shownDay(/Tuesday, October 27/)
    view.unmount()
})

// Home keeps today's matchup beside a day that failed, but only while it stays mounted.
it.each(['server error', 'offline'])('returns to today when the day left cannot load (%s)', async failure => {
    const { router, view } = await open('/')
    await shownDay(/Tuesday, October 27/)
    const read = boundary.read.getMockImplementation()!
    boundary.read.mockImplementation(async scope => {
        if (scope.params.date === '2026-10-28') throw new Error('This day is unavailable')
        return read(scope)
    })
    if (failure === 'offline') boundary.online = false
    fireEvent.click(screen.getByRole('button', { name: /Wednesday, October 28/ }))
    expect(await screen.findByText(/Couldn.t load this day/)).toBeTruthy()
    await act(() => router.navigate('/player/player-a'))
    await act(() => router.navigate(-1))
    await shownDay(/Tuesday, October 27/)
    view.unmount()
})
