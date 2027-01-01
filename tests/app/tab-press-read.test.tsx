// @vitest-environment happy-dom
// Pressing a main tab starts its page's first read, which the page must then join. These tests open the real pages
// from the real tab bar, so a page that starts to ask for anything else fails here instead of quietly reading twice.
import { boundary } from '../helpers/screen-view-boundary'
import { Suspense } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

const app = vi.hoisted(() => {
    const league = { id: 'league', name: 'Sunday Dynasty', status: 'active', timezone: 'America/New_York', roster_size: 3, ir_slots: 1, taxi_slots: 1, scoring_settings: { points: 1 } }
    return { width: 390, league, member: { id: 'member', team_name: 'Comets', role: 'manager', leagues: league } }
})
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: boundary.owner } }) }))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: app.member, memberships: [app.member], currentLeague: app.league, membershipValidated: true, membershipStatus: 'ready', online: true,
}) }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: app.width, height: 844 }) }))

let router: ReturnType<typeof createMemoryRouter>
afterEach(() => { cleanup(); router.dispose() })

const pages = {
    Matchup: ['/', 'home', () => import('@/app/(tabs)/index')],
    Roster: ['/roster', 'roster', () => import('@/components/screens/tabs/roster')],
    Players: ['/players', 'players', () => import('@/components/screens/tabs/players')],
    Trades: ['/trades', 'trades', () => import('@/components/screens/tabs/trades')],
    League: ['/league', 'league', () => import('@/components/screens/tabs/league')],
    Profile: ['/profile', 'profile', () => import('@/components/screens/tabs/profile')],
} as const
const names = Object.keys(pages) as (keyof typeof pages)[]

// The phone's bar has no Profile.
it.each([...names.slice(0, -1).map(name => [name, 390] as const), ...names.map(name => [name, 1440] as const)])('%s joins the read its press started at width %i', async (name, width) => {
    app.width = width
    boundary.read.mockReturnValue(new Promise(() => {}))
    vi.doUnmock('@/lib/navigation')
    const { KeptTabs } = await import('@/components/navigation/KeptTabs')
    const { WebAppShell } = await import('@/components/navigation/WebTabShell')
    const { FeedbackProvider } = await import('@/components/ui/feedback')
    const [path, view, load] = pages[name]
    const Page = (await load()).default
    router = createMemoryRouter([{
        element: <WebAppShell><KeptTabs /></WebAppShell>, children: [{ path: '/start', element: <h1>Start</h1> }, { path, element: <Page /> }],
    }], { initialEntries: ['/start'] })
    await act(async () => { render(<FeedbackProvider><Suspense><RouterProvider router={router} useTransitions={false} /></Suspense></FeedbackProvider>) })
    const reads = () => boundary.read.mock.calls.filter(([scope]) => scope.screen === view)
    const tab = screen.getAllByRole('link', { name: new RegExp(`^${name}`) })[0]
    await act(async () => { fireEvent.pointerDown(tab, { isPrimary: true, button: 0, pointerType: width === 390 ? 'touch' : 'mouse' }) })
    expect(reads()).toHaveLength(1)
    await act(async () => { fireEvent.click(tab) })
    expect(router.state.location.pathname).toBe(path)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
    expect(reads()).toHaveLength(1)
})
