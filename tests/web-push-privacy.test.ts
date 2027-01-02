// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { act, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { authStorageKey, readStoredAuth } from '@/lib/auth-session'
import { fixtureProject, inspectFixtureSession } from './helpers/auth-session'
import { AuthProvider } from '@/hooks/use-auth'

vi.mock('@/lib/supabase', () => ({
    readStoredAuthState: () => readStoredAuth(localStorage, fixtureProject),
    inspectAuthSession: inspectFixtureSession,
    supabaseAuthStorageKey: authStorageKey(fixtureProject),
    localAuthChangeEvent: 'pancake-local-auth-change',
    supabase: { auth: {
        getSession: async () => ({ data: { session: readStoredAuth(localStorage, fixtureProject).session }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        startAutoRefresh() {},
    } },
}))

type TestEvent = {
    data?: { json: () => unknown; text: () => string } | Record<string, unknown>
    notification?: { close: () => void; data: Record<string, unknown> }
    waitUntil: (promise: Promise<unknown>) => void
}

const GENERIC = {
    body: 'Open Pancake to check for updates.', icon: '/pwa-192.png', badge: '/pwa-192.png', tag: 'pancake', renotify: true, data: { url: '/' },
}

// A Cache Storage stand-in, so the signed-in account survives like it does in a real worker.
function cacheStorage() {
    const entries = new Map<string, string>()
    const cache = {
        match: async (key: string) => entries.has(key) ? new Response(entries.get(key)) : undefined,
        put: async (key: string, response: Response) => { entries.set(key, await response.text()) },
        delete: async (key: string) => entries.delete(key),
    }
    return { open: async () => cache }
}

function worker({ withCaches = true } = {}) {
    const listeners = new Map<string, ((event: TestEvent) => void)[]>()
    const showNotification = vi.fn(async (_title: string, _options: unknown) => undefined)
    const postMessage = vi.fn()
    const client = { url: 'https://app.test/', focus: vi.fn(async () => undefined), postMessage }
    const self = {
        addEventListener: (name: string, listener: (event: TestEvent) => void) => listeners.set(name, [...listeners.get(name) ?? [], listener]),
        registration: { showNotification },
        location: { origin: 'https://app.test' },
        clients: { matchAll: async () => [client], openWindow: vi.fn() },
    }
    new Function('self', 'caches', readFileSync('public/sw.js', 'utf8'))(self, withCaches ? cacheStorage() : undefined)
    const dispatch = async (name: string, event: Omit<TestEvent, 'waitUntil'>) => {
        const pending: Promise<unknown>[] = []
        for (const listener of listeners.get(name) ?? []) listener({ ...event, waitUntil: (promise) => pending.push(promise) })
        await Promise.all(pending)
    }
    return {
        showNotification, postMessage, dispatch,
        signIn: (userId: string | null) => dispatch('message', { data: { type: 'PANCAKE_PUSH_OWNER', userId } }),
        push: (payload: unknown) => dispatch('push', { data: { json: () => payload, text: () => JSON.stringify(payload) } }),
    }
}

const tradePush = (userId: string) => ({
    title: 'Trade offered', body: 'Team B sent you a trade.', url: '/trades?tab=offers&tradeId=t1&league=l1', tag: '/trades?tab=offers&tradeId=t1&league=l1', userId,
})

it('shows the notification copy and keeps its link when the push names the signed-in account', async () => {
    const sw = worker()
    await sw.signIn('a')
    await sw.push(tradePush('a'))
    expect(sw.showNotification).toHaveBeenCalledExactlyOnceWith('Trade offered', {
        body: 'Team B sent you a trade.', icon: '/pwa-192.png', badge: '/pwa-192.png', renotify: true,
        tag: '/trades?tab=offers&tradeId=t1&league=l1', data: { url: '/trades?tab=offers&tradeId=t1&league=l1', userId: 'a' },
    })
})

it('hides a push queued for another account, after logout, or before any account was recorded', async () => {
    for (const setup of [async (sw: ReturnType<typeof worker>) => sw.signIn('b'),
        async (sw: ReturnType<typeof worker>) => { await sw.signIn('a'); await sw.signIn(null) },
        async () => {}]) {
        const sw = worker()
        await setup(sw)
        await sw.push(tradePush('a'))
        expect(sw.showNotification).toHaveBeenCalledExactlyOnceWith('Pancake', GENERIC)
        expect(JSON.stringify(sw.showNotification.mock.calls)).not.toContain('Trade offered')
    }
})

// A damaged cold start never mounts the signed-in notification listener or its sign-out cleanup.
it.each(['controlled', 'waiting for activation'])('hides the prior account’s trade after a damaged start: %s', async mode => {
    const sw = worker()
    await sw.signIn('previous')
    const messages: Promise<void>[] = []
    const active = { postMessage: (data: Record<string, unknown>) => messages.push(sw.dispatch('message', { data })) }
    const ready = Promise.withResolvers<{ active: typeof active }>()
    vi.stubGlobal('navigator', { onLine: true, serviceWorker: {
        controller: mode === 'controlled' ? active : null, ready: ready.promise,
    } })
    const key = authStorageKey(fixtureProject)
    localStorage.setItem(key, '{"user":')
    let view: ReturnType<typeof render> | undefined
    try {
        await act(async () => { view = render(createElement(AuthProvider, null, null)) })
        if (mode !== 'controlled') await act(async () => { ready.resolve({ active }) })
        await Promise.all(messages)
        await sw.push(tradePush('previous'))
        expect(sw.showNotification).toHaveBeenCalledExactlyOnceWith('Pancake', GENERIC)
    } finally {
        view?.unmount()
        localStorage.removeItem(key)
        vi.unstubAllGlobals()
    }
})

it('stays generic for old-server payloads and when the worker cannot read Cache Storage', async () => {
    const legacy = worker()
    await legacy.signIn('a')
    await legacy.push({ title: 'Pancake', body: 'Open Pancake to check for updates.', url: '/' })
    expect(legacy.showNotification).toHaveBeenCalledExactlyOnceWith('Pancake', GENERIC)

    const blind = worker({ withCaches: false })
    await blind.signIn('a')
    await blind.push(tradePush('a'))
    expect(blind.showNotification).toHaveBeenCalledExactlyOnceWith('Pancake', GENERIC)
})

it('keeps malformed payload text private and still displays a visible notification', async () => {
    const sw = worker()
    await sw.signIn('a')
    await sw.dispatch('push', { data: { json: () => { throw new Error('invalid') }, text: () => 'Private account text' } })
    expect(sw.showNotification).toHaveBeenCalledOnce()
    expect(JSON.stringify(sw.showNotification.mock.calls)).not.toContain('Private account text')
})

it('never links off the app origin', async () => {
    for (const url of ['https://evil.test/x', '//evil.test/x', '/\\evil.test', 42]) {
        const sw = worker()
        await sw.signIn('a')
        await sw.push({ ...tradePush('a'), url, tag: 'x' })
        expect(sw.showNotification.mock.calls[0][1]).toMatchObject({ data: { url: '/' } })
    }
})

it('opens the notification screen for its account and the home screen after an account switch', async () => {
    const sw = worker()
    await sw.signIn('a')
    const close = vi.fn()
    const notification = { close, data: { url: '/trades?tab=offers&tradeId=t1&league=l1', userId: 'a' } }
    await sw.dispatch('notificationclick', { notification })
    expect(close).toHaveBeenCalledOnce()
    expect(sw.postMessage).toHaveBeenLastCalledWith({ type: 'PANCAKE_NOTIFICATION_CLICK', url: '/trades?tab=offers&tradeId=t1&league=l1' })

    await sw.signIn('b')
    await sw.dispatch('notificationclick', { notification })
    expect(sw.postMessage).toHaveBeenLastCalledWith({ type: 'PANCAKE_NOTIFICATION_CLICK', url: '/' })
})
