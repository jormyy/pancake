import '../setup-expo'
import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RootLayout, * as RootExports from '@/app/_layout'
import * as ModalExports from '@/app/(modals)/_layout'

const navigation = vi.hoisted(() => ({
    ready: false, authenticated: false, replace: vi.fn(), segments: ['(auth)', 'sign-in'],
    mounted: [] as string[],
    mounts: { boot: 0, league: 0, stack: 0 },
}))

vi.mock('@/components/screens/player/[id]', () => ({ default: () => null }))
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: 'View', StyleSheet: { create: (value: unknown) => value } }))
vi.mock('@react-navigation/native', () => ({ DefaultTheme: { colors: {} }, ThemeProvider: ({ children }: React.PropsWithChildren) => children }))
vi.mock('@/constants/fonts', () => ({ criticalFonts: {} }))
vi.mock('@expo-google-fonts/outfit', () => ({ Outfit_500Medium: 500, Outfit_600SemiBold: 600, Outfit_700Bold: 700 }))
vi.mock('expo-font', () => ({ useFonts: () => [], FontDisplay: { SWAP: 'swap' } }))
vi.mock('expo-status-bar', () => ({ StatusBar: () => null }))
vi.mock('@/hooks/use-auth', () => ({ AuthProvider: ({ children }: React.PropsWithChildren) => children, useAuth: () => ({ session: navigation.authenticated ? { user: { id: 'user' } } : null, loading: false }) }))
vi.mock('@/contexts/league-context', () => ({
    LeagueProvider: ({ children }: React.PropsWithChildren) => {
        navigation.mounted.push('league')
        React.useEffect(() => { navigation.mounts.league += 1 }, [])
        return children
    },
    useLeagueContext: () => ({ current: null }),
}))
vi.mock('@/hooks/use-web-push-notifications', () => ({ useWebPushNotifications: () => { navigation.mounted.push('push') } }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState', StatusEmptyState: 'StatusEmptyState' }))
vi.mock('@/components/ui/feedback', () => ({ FeedbackProvider: ({ children }: React.PropsWithChildren) => children }))
vi.mock('@/components/ui', () => ({ FeedbackProvider: ({ children }: React.PropsWithChildren) => children }))
vi.mock('@/components/auth/AuthHydrationFrame', () => ({ AuthHydrationFrame: ({ children }: React.PropsWithChildren) => children }))
vi.mock('@/components/LeagueAccessNotice', () => ({ LeagueAccessNotice: () => { navigation.mounted.push('access'); return null } }))
vi.mock('@/components/OfflineMutationNotice', () => ({ OfflineMutationNotice: () => { navigation.mounted.push('offline'); return null } }))
vi.mock('@/hooks/use-perf-beacon', () => ({ PerfBeacon: () => { navigation.mounted.push('perf'); return null } }))
vi.mock('@/components/navigation/WebTabShell', () => ({
    WebAppShell: ({ children, chrome }: React.PropsWithChildren<{ chrome?: boolean }>) => {
        navigation.mounted.push(chrome ? 'shell' : 'shell-bare')
        return children
    },
}))
vi.mock('@/hooks/use-boot-shell-handoff', () => ({ useBootShellHandoff: () => { navigation.mounts.boot += 1 } }))
vi.mock('expo-router', () => ({
    usePathname: () => '/sign-in', useGlobalSearchParams: () => ({}),
    useNavigationContainerRef: () => ({ addListener: () => () => {} }),
    useRouter: () => ({ replace: navigation.replace }), useSegments: () => navigation.segments,
    Stack: Object.assign(({ children }: React.PropsWithChildren) => {
        const [ready, setReady] = React.useState(false)
        navigation.ready = ready
        React.useEffect(() => { navigation.mounts.stack += 1; setReady(true) }, [])
        return children
    }, { Screen: 'Screen' }),
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let screen: ReactTestRenderer

beforeEach(() => {
    navigation.ready = false
    navigation.authenticated = false
    navigation.segments = ['(auth)', 'sign-in']
    navigation.mounted.length = 0
    navigation.mounts.boot = 0
    navigation.mounts.league = 0
    navigation.mounts.stack = 0
    navigation.replace.mockReset().mockImplementation(() => {
        if (!navigation.ready) throw new Error('Navigation is not mounted')
    })
})
afterEach(async () => { await act(async () => screen?.unmount()); vi.unstubAllGlobals() })

it('suppresses the unmatched-route header before the route mounts', async () => {
    await act(async () => { screen = create(React.createElement(RootLayout)) })
    expect(screen.root.findByProps({ name: '+not-found' }).props.options.headerShown).toBe(false)
})

it('waits for the navigator to mount before redirecting a cached session', async () => {
    navigation.authenticated = true
    await act(async () => { screen = create(React.createElement(RootLayout)) })
    expect(navigation.replace).toHaveBeenCalledWith('/')
})

it('keeps auth routes inside the stable shell without authenticated runtime providers', async () => {
    await act(async () => { screen = create(React.createElement(RootLayout)) })
    expect([...new Set(navigation.mounted)]).toEqual(['league', 'shell-bare'])
})

it('mounts the authenticated shell and its providers for signed-in app routes', async () => {
    navigation.authenticated = true
    navigation.segments = ['(tabs)']
    await act(async () => { screen = create(React.createElement(RootLayout)) })
    expect([...new Set(navigation.mounted)]).toEqual(['league', 'push', 'perf', 'shell', 'access', 'offline'])
})

it('keeps the league provider mounted on app routes while the session restores', async () => {
    navigation.segments = ['(tabs)']
    await act(async () => { screen = create(React.createElement(RootLayout)) })
    expect([...new Set(navigation.mounted)]).toEqual(['league', 'shell-bare'])
})

it('hands the boot shell off on unauthenticated auth routes', async () => {
    await act(async () => { screen = create(React.createElement(RootLayout)) })
    expect(navigation.mounts.boot).toBeGreaterThan(0)
})

it('hands the boot shell off while an app route waits for the session', async () => {
    navigation.segments = ['(tabs)']
    await act(async () => { screen = create(React.createElement(RootLayout)) })
    expect(navigation.mounts.boot).toBeGreaterThan(0)
})

it('does not remount the stack or league provider when auth settles', async () => {
    navigation.segments = ['(tabs)']
    await act(async () => { screen = create(React.createElement(RootLayout)) })
    expect(navigation.mounts.stack).toBe(1)
    expect(navigation.mounts.league).toBe(1)

    navigation.authenticated = true
    await act(async () => { screen.update(React.createElement(RootLayout)) })
    expect(navigation.mounts.stack).toBe(1)
    expect(navigation.mounts.league).toBe(1)
    expect(navigation.mounted).toContain('shell')

    navigation.authenticated = false
    await act(async () => { screen.update(React.createElement(RootLayout)) })
    expect(navigation.mounts.stack).toBe(1)
    expect(navigation.mounts.league).toBe(1)
})


it('suppresses the player header before the lazy route mounts', async () => {
    await act(async () => { screen = create(React.createElement(RootLayout)) })
    expect(screen.root.findByProps({ name: 'player/[id]' }).props.options?.headerShown).toBe(false)
})

it.each([['root', RootExports], ['modals', ModalExports]])('offers a reload for a failed lazy route under %s', async (_name, layout) => {
    const reload = vi.fn()
    const retry = vi.fn(async () => {})
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { reload } }))
    const Boundary = (layout as { ErrorBoundary?: React.ComponentType<{ error: Error; retry: () => Promise<void> }> }).ErrorBoundary
    expect(Boundary).toEqual(expect.any(Function))
    await act(async () => { screen = create(React.createElement(Boundary!, { error: new Error('Loading module failed'), retry })) })
    const fallback = screen.root.findByType('EmptyState' as React.ElementType)
    expect(fallback.props.actionLabel).toBe('Reload')
    await act(async () => fallback.props.onAction())
    expect(reload).toHaveBeenCalledOnce()
    expect(retry).not.toHaveBeenCalled()
})

it.each([['root', RootExports], ['modals', ModalExports]])('retries a failed route under %s without a browser', async (_name, layout) => {
    vi.stubGlobal('window', undefined)
    const retry = vi.fn(async () => {})
    const Boundary = (layout as { ErrorBoundary?: React.ComponentType<{ error: Error; retry: () => Promise<void> }> }).ErrorBoundary
    expect(Boundary).toEqual(expect.any(Function))
    await act(async () => { screen = create(React.createElement(Boundary!, { error: new Error('Unavailable module'), retry })) })
    await act(async () => screen.root.findByType('EmptyState' as React.ElementType).props.onAction())
    expect(retry).toHaveBeenCalledOnce()
})
