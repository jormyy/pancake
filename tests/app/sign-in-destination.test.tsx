// @vitest-environment happy-dom
import { authStorageKey, readStoredAuth } from '@/lib/auth-session'
import { authSession, fixtureProject, inspectFixtureSession } from '../helpers/auth-session'
import type { PropsWithChildren } from 'react'
import { AuthApiError } from '@supabase/supabase-js'
import { act, cleanup, render } from '@testing-library/react'
import { createMemoryRouter, createPath, RouterProvider, type InitialEntry } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import RootLayout from '@/app/_layout'

const client = vi.hoisted(() => ({ changed: (_event: string, _session: unknown) => {} }))
vi.mock('@/lib/supabase', () => ({
    readStoredAuthState: () => readStoredAuth(localStorage, fixtureProject),
    inspectAuthSession: inspectFixtureSession,
    supabaseAuthStorageKey: authStorageKey(fixtureProject), localAuthChangeEvent: 'pancake-local-auth-change',
    supabase: { auth: {
        getSession: async () => {
            const stored = readStoredAuth(localStorage, fixtureProject)
            if (stored.status !== 'expired') return { data: { session: stored.session }, error: null }
            // The client discards a session the server will not renew, so the next document finds nothing expired.
            localStorage.removeItem(key)
            return { data: { session: null }, error: new AuthApiError('Invalid Refresh Token', 400, 'refresh_token_not_found') }
        },
        onAuthStateChange: (callback: typeof client.changed) => {
            client.changed = callback
            return { data: { subscription: { unsubscribe: () => {} } } }
        },
        startAutoRefresh: () => {}, stopAutoRefresh: () => {},
    } },
}))
vi.mock('@/contexts/league-context', () => ({ LeagueProvider: ({ children }: PropsWithChildren) => children }))
vi.mock('@/components/navigation/WebTabShell', () => ({ WebAppShell: ({ children }: PropsWithChildren) => children }))
vi.mock('@/components/LeagueAccessNotice', () => ({ LeagueAccessNotice: () => null }))
vi.mock('@/components/OfflineMutationNotice', () => ({ OfflineMutationNotice: () => null }))
vi.mock('@/hooks/use-web-push-notifications', () => ({ useWebPushNotifications: () => {} }))
vi.mock('@/hooks/use-perf-beacon', () => ({ PerfBeacon: () => null }))
vi.mock('@/components/navigation/PlayerPreparation', () => ({ PlayerPreparation: () => null }))
vi.mock('@/lib/deferred-screens', () => ({ preloadAuthenticatedScreens: () => {} }))

const key = authStorageKey(fixtureProject)
const matchup = '/matchup?matchupId=m1&date=2026-01-02'
let router: ReturnType<typeof createMemoryRouter>
function leave() {
    cleanup()
    router?.dispose()
}
afterEach(() => {
    leave()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    localStorage.clear()
    sessionStorage.clear()
})

/** Loads a new document in the same tab: storage survives, memory does not. */
async function open(entry: InitialEntry, load: NavigationTimingType = 'navigate') {
    leave()
    vi.spyOn(performance, 'getEntriesByType').mockImplementation(kind =>
        kind === 'navigation' ? [{ type: load } as PerformanceNavigationTiming] : [])
    router = createMemoryRouter([{ element: <RootLayout />, children: [{ path: '*', element: 'Page' }] }], {
        initialEntries: [entry],
    })
    await act(async () => { render(<RouterProvider router={router} useTransitions={false} />) })
}
const address = () => createPath(router.state.location)
const saveSession = (person: string, expiresAt?: number) => {
    const session = authSession(person, expiresAt)
    localStorage.setItem(key, JSON.stringify(session))
    return session
}
const signIn = (person: string) => act(async () => { client.changed('SIGNED_IN', saveSession(person)) })
const signOut = () => act(async () => {
    localStorage.removeItem(key)
    client.changed('SIGNED_OUT', null)
})

// Incoming links to these pages landed on Home after a successful form submission.
it.each(['/players', matchup, '/profile', '/player/player-2#stats'])(
    'returns to %s after sign-in rather than inserting the form into history', async link => {
        await open(link)
        expect(address()).toBe('/sign-in')
        await open(router.state.location, 'reload')
        await signIn('manager')
        expect(address()).toBe(link)
        expect(router.state.historyAction).toBe('REPLACE')
        expect(router.state.location.state).toBeNull()
    },
)

it('does not reuse a prior account’s address after signing out', async () => {
    await open(matchup)
    await signIn('manager')
    expect(address()).toBe(matchup)
    await signOut()
    expect(address()).toBe('/sign-in')
    await signIn('other')
    expect(address()).toBe('/')
})

// A new document forgets who was here, so Back gave the last person's page to whoever signed in next.
it.each<[end: 'sign-out' | 'refused renewal', load: NavigationTimingType, storage: 'working' | 'full']>([
    ['sign-out', 'back_forward', 'working'],
    ['refused renewal', 'back_forward', 'working'],
    ['sign-out', 'reload', 'working'],
    ['refused renewal', 'reload', 'working'],
    ['sign-out', 'back_forward', 'full'],
])('keeps the last person’s page from the next after a %s and a %s load with %s storage', async (end, load, storage) => {
    if (storage === 'full') vi.stubGlobal('sessionStorage', {
        getItem: () => null, removeItem: () => {}, clear: () => {},
        setItem: () => { throw new DOMException('Full', 'QuotaExceededError') },
    })
    saveSession('manager', end === 'refused renewal' ? Math.floor(Date.now() / 1000) - 1 : undefined)
    await open(matchup)
    if (end === 'sign-out') {
        expect(address()).toBe(matchup)
        await signOut()
    }
    expect(address()).toBe('/sign-in')
    await open(matchup, load)
    expect(address()).toBe('/sign-in')
    await signIn('other')
    expect(address()).toBe('/')
})

it('does not resume a link left on the form before another account used the tab', async () => {
    await open('/players')
    const form = router.state.location
    await open('/')
    await signIn('manager')
    await signOut()
    await open(form, 'back_forward')
    await signIn('other')
    expect(address()).toBe('/')
})

it.each(['https://example.org/players', '//example.org/profile', '/unknown', '/sign-up'])(
    'only resumes app destinations, not %s', async requestedPath => {
        await open({ pathname: '/sign-in', state: { requestedPath } })
        // Visiting another auth screen would bounce to Home too, but briefly expose the wrong form.
        const visited: string[] = []
        router.subscribe(({ location }) => visited.push(createPath(location)))
        await signIn('manager')
        expect(visited).toEqual(['/'])
    },
)

it('keeps an unknown address out of the form’s history entry', async () => {
    await open('/unknown?next=//example.org')
    expect(address()).toBe('/sign-in')
    expect(router.state.location.state).toBeNull()
})
