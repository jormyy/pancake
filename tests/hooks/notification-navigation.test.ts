import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { useWebPushNotifications } from '@/hooks/use-web-push-notifications'

const route = vi.hoisted(() => ({ push: vi.fn(), dismissTo: vi.fn(), setParams: vi.fn() }))
const state = vi.hoisted(() => ({
    params: {} as { league?: string },
    user: null as { id: string } | null,
    league: { memberships: [] as { id: string; leagues: { id: string } }[], current: null as { id: string } | null, setCurrent: vi.fn(), membershipValidated: true },
}))
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('@/lib/navigation', () => ({ useRouter: () => route, useGlobalSearchParams: () => state.params }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: state.user }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => state.league }))
vi.mock('@/lib/web-push', () => ({ syncWebPushSubscription: vi.fn() }))
vi.mock('@/lib/lifecycle', () => ({ onLifecycle: () => () => {}, readsAllowed: () => false }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const Probe = () => { useWebPushNotifications(); return null }
const mount = async () => {
    let screen!: ReactTestRenderer
    await act(async () => { screen = create(React.createElement(Probe)) })
    return screen
}

afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    state.params = {}
    state.user = null
    state.league = { memberships: [], current: null, setCurrent: vi.fn(), membershipValidated: true }
})

it('returns notification taps to the existing tab tree', async () => {
    const worker = new EventTarget()
    vi.stubGlobal('navigator', { serviceWorker: worker })
    const screen = await mount()
    try {
        await act(async () => { worker.dispatchEvent(new MessageEvent('message', { data: { type: 'PANCAKE_NOTIFICATION_CLICK', url: '/trades?tradeId=offer' } })) })
        expect(route.dismissTo).toHaveBeenCalledExactlyOnceWith('/trades?tradeId=offer')
        expect(route.push).not.toHaveBeenCalled()
    } finally { await act(async () => screen.unmount()) }
})

it('tells the service worker which account is signed in, and clears it on sign-out', async () => {
    const active = { postMessage: vi.fn() }
    const worker = Object.assign(new EventTarget(), { controller: null, ready: Promise.resolve({ active }) })
    vi.stubGlobal('navigator', { serviceWorker: worker })
    state.user = { id: 'user-a' }
    const screen = await mount()
    expect(active.postMessage).toHaveBeenLastCalledWith({ type: 'PANCAKE_PUSH_OWNER', userId: 'user-a' })
    await act(async () => screen.unmount())
    expect(active.postMessage).toHaveBeenLastCalledWith({ type: 'PANCAKE_PUSH_OWNER', userId: null })
})

it('switches to the league a notification link names, then drops the param', async () => {
    vi.stubGlobal('navigator', { serviceWorker: new EventTarget() })
    const other = { id: 'member-2', leagues: { id: 'league-2' } }
    state.league.memberships = [{ id: 'member-1', leagues: { id: 'league-1' } }, other]
    state.league.current = { id: 'member-1' }
    state.params = { league: 'league-2' }
    const screen = await mount()
    expect(state.league.setCurrent).toHaveBeenCalledExactlyOnceWith(other)
    expect(route.setParams).not.toHaveBeenCalled()

    state.league.current = other
    await act(async () => screen.update(React.createElement(Probe)))
    expect(route.setParams).toHaveBeenCalledExactlyOnceWith({ league: undefined })
    await act(async () => screen.unmount())
})

it('drops a league param the account is not a member of without switching', async () => {
    vi.stubGlobal('navigator', { serviceWorker: new EventTarget() })
    state.league.memberships = [{ id: 'member-1', leagues: { id: 'league-1' } }]
    state.league.current = { id: 'member-1' }
    state.params = { league: 'league-gone' }
    const screen = await mount()
    expect(state.league.setCurrent).not.toHaveBeenCalled()
    expect(route.setParams).toHaveBeenCalledExactlyOnceWith({ league: undefined })
    await act(async () => screen.unmount())
})
