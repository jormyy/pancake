// @vitest-environment happy-dom
import { createContext, type PropsWithChildren, useContext } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { createMemoryRouter, createPath, RouterProvider, type InitialEntry } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import RootLayout from '@/app/_layout'

const Account = createContext<string | null>(null)
vi.mock('@/hooks/use-auth', () => ({
    AuthProvider: ({ children }: PropsWithChildren) => children,
    useAuth: () => {
        const id = useContext(Account)
        return { session: id ? { user: { id } } : null, loading: false, restorationStatus: id ? 'valid' : 'missing' }
    },
}))
vi.mock('@/contexts/league-context', () => ({ LeagueProvider: ({ children }: PropsWithChildren) => children }))
vi.mock('@/components/navigation/WebTabShell', () => ({ WebAppShell: ({ children }: PropsWithChildren) => children }))
vi.mock('@/components/LeagueAccessNotice', () => ({ LeagueAccessNotice: () => null }))
vi.mock('@/components/OfflineMutationNotice', () => ({ OfflineMutationNotice: () => null }))
vi.mock('@/hooks/use-web-push-notifications', () => ({ useWebPushNotifications: () => {} }))
vi.mock('@/hooks/use-perf-beacon', () => ({ PerfBeacon: () => null }))
vi.mock('@/lib/deferred-screens', () => ({ preloadAuthenticatedScreens: () => {} }))

let router: ReturnType<typeof createMemoryRouter>
afterEach(() => {
    cleanup()
    router.dispose()
})

function open(entry: InitialEntry) {
    router = createMemoryRouter([{ element: <RootLayout />, children: [{ path: '*', element: 'Page' }] }], {
        initialEntries: [entry],
    })
    const tree = (account: string | null) => (
        <Account.Provider value={account}><RouterProvider router={router} useTransitions={false} /></Account.Provider>
    )
    const { rerender } = render(tree(null))
    return (account: string | null) => act(async () => { rerender(tree(account)) })
}

// Incoming links to these pages landed on Home after a successful form submission.
it.each(['/players', '/matchup?matchupId=m1&date=2026-01-02', '/profile', '/player/player-2#stats'])(
    'returns to %s after sign-in rather than inserting the form into history', async address => {
        const setAccount = open(address)
        expect(createPath(router.state.location)).toBe('/sign-in')
        await setAccount('manager')
        expect(createPath(router.state.location)).toBe(address)
        expect(router.state.historyAction).toBe('REPLACE')
        expect(router.state.location.state).toBeNull()
    },
)

it('does not reuse a prior account’s address after signing out', async () => {
    const setAccount = open('/matchup?matchupId=m1&date=2026-01-02')
    await setAccount('manager')
    expect(router.state.location.pathname).toBe('/matchup')
    await setAccount(null)
    expect(router.state.location.pathname).toBe('/sign-in')
    await setAccount('other')
    expect(createPath(router.state.location)).toBe('/')
})

it.each(['https://example.org/players', '//example.org/profile', '/unknown', '/sign-up'])(
    'only resumes app destinations, not %s', async requestedPath => {
        const setAccount = open({ pathname: '/sign-in', state: { requestedPath } })
        // Visiting another auth screen would bounce to Home too, but briefly expose the wrong form.
        const visited: string[] = []
        router.subscribe(({ location }) => visited.push(createPath(location)))
        await setAccount('manager')
        expect(visited).toEqual(['/'])
    },
)
