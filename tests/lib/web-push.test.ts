import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RequestError } from '@/lib/shared/errors'

const mocks = vi.hoisted(() => ({
    apiPost: vi.fn(), apiReadPost: vi.fn(), sessionOwner: vi.fn(), sessionGeneration: vi.fn(),
    captureWebPushIntent: vi.fn(), admitWebPushIntent: vi.fn(), closeWebPushIntent: vi.fn(),
    assertWebPushIntent: vi.fn(), readWebPushAuthority: vi.fn(), saveWebPushAuthority: vi.fn(), retireWebPushEndpoint: vi.fn(),
    markWebPushRetiring: vi.fn(), clearWebPushRetiring: vi.fn(),
}))
vi.mock('@/lib/shared/api', () => ({ apiPost: mocks.apiPost, apiReadPost: mocks.apiReadPost }))
vi.mock('@/lib/session-cache-registry', () => ({ sessionOwner: mocks.sessionOwner, sessionGeneration: mocks.sessionGeneration }))
vi.mock('@/lib/web-push-state', () => mocks)
import type { WebPushAuthority, WebPushIntent } from '@/lib/web-push-state'
let intent: WebPushIntent
const authorities = new Map<string, WebPushAuthority>()

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((yes) => { resolve = yes })
    return { promise, resolve }
}

const PUBLIC_KEY = 'BPcMbnWQL5GOYX_5LKZXT6sLmHiMsJSiEvIFvfcDvX7IZ9qqtq68onpTPEYmyxSQNiH7UD_98AUcQ12kBoxz_0s'
const OTHER_KEY_BYTES = new Uint8Array(65).fill(7).buffer

type FakeSubscription = {
    endpoint: string
    options: { applicationServerKey: ArrayBuffer | null }
    toJSON: () => { keys: { p256dh: string; auth: string } }
    unsubscribe: ReturnType<typeof vi.fn>
}

function fakeSubscription(endpoint: string, key: ArrayBuffer | null): FakeSubscription {
    return {
        endpoint,
        options: { applicationServerKey: key },
        toJSON: () => ({ keys: { p256dh: 'p256dh-key', auth: 'auth-key' } }),
        unsubscribe: vi.fn(async () => true),
    }
}

function keyBytes(): ArrayBuffer {
    const normalized = PUBLIC_KEY.replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(normalized + '='.repeat((4 - (normalized.length % 4)) % 4))
    return Uint8Array.from(binary, (char) => char.charCodeAt(0)).buffer
}

let current: FakeSubscription | null
let permission: NotificationPermission
const calls: string[] = []
const server = new Map<string, string>()
const serverKeys = new Map<string, { p256dh: string; auth: string }>()
const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(async () => {
        calls.push('subscribe')
        current = fakeSubscription('https://web.push.apple.com/new', keyBytes())
        return current
    }),
}

function installBrowser({ push = true, userAgent = 'Mozilla/5.0 (Macintosh)' } = {}) {
    const registration = { pushManager }
    vi.stubGlobal('navigator', {
        userAgent,
        platform: 'MacIntel',
        maxTouchPoints: 0,
        serviceWorker: {
            getRegistration: vi.fn(async () => registration),
            register: vi.fn(async () => registration),
            ready: Promise.resolve(registration),
        },
    })
    vi.stubGlobal('window', {
        ...(push ? { PushManager: class {}, Notification: class {} } : {}),
        matchMedia: () => ({ matches: false }),
    })
    vi.stubGlobal('Notification', {
        get permission() { return permission },
        requestPermission: vi.fn(async () => {
            calls.push('requestPermission')
            permission = 'granted'
            return permission
        }),
    })
}

async function load() {
    vi.resetModules()
    return import('@/lib/web-push')
}

function failStatus(status: number, code?: string) {
    const normal = mocks.apiReadPost.getMockImplementation()!
    mocks.apiReadPost.mockImplementation(async (...args: Parameters<typeof mocks.apiReadPost>) => {
        if (args[0] === '/profile/web-push/status') throw new RequestError('Not found', { status, code })
        return normal(...args)
    })
}

beforeEach(async () => {
    vi.clearAllMocks()
    calls.length = 0
    server.clear()
    serverKeys.clear()
    authorities.clear()
    intent = { revision: 'initial-test', ownerId: 'owner-a', allowed: true, pushEnabled: true, reason: 'active' }
    mocks.sessionOwner.mockReturnValue('owner-a')
    mocks.sessionGeneration.mockReturnValue(1)
    mocks.captureWebPushIntent.mockImplementation(async () => ({ ...intent }))
    mocks.admitWebPushIntent.mockImplementation(async (previous: WebPushIntent, ownerId: string, action: string) => {
        if (previous.revision !== intent.revision || (action === 'enable' && intent.reason === 'logout')) return null
        const sameOwner = intent.ownerId !== null && intent.ownerId === ownerId
        const allowed = action === 'enable' || (intent.pushEnabled && sameOwner)
        intent = {
            ...intent, ownerId, allowed, pushEnabled: allowed,
            reason: allowed ? 'active' : 'disabled', revision: crypto.randomUUID(),
        }
        return { ...intent }
    })
    mocks.closeWebPushIntent.mockImplementation(async (ownerId: string, reason: 'disabled' | 'logout') => {
        intent = { ...intent, ownerId, allowed: false, reason, revision: crypto.randomUUID() }
        return { ...intent }
    })
    mocks.assertWebPushIntent.mockImplementation(async (previous: WebPushIntent) => {
        if (!intent.allowed || previous.revision !== intent.revision) throw new Error('intent changed')
    })
    mocks.readWebPushAuthority.mockImplementation(async (endpoint: string, _intent: WebPushIntent, pending = false) => {
        const authority = authorities.get(endpoint) ?? { generation: 0, ownerId: null, revocationCredential: 'A'.repeat(43) }
        if (!authorities.has(endpoint) || pending) authorities.set(endpoint, { ...authority, ownerId: null })
        return { ...authority }
    })
    mocks.saveWebPushAuthority.mockImplementation(async (endpoint: string, authority: WebPushAuthority) => { authorities.set(endpoint, authority) })
    mocks.retireWebPushEndpoint.mockImplementation(async (previous: WebPushIntent, endpoint: string) => {
        if (previous.revision !== intent.revision || intent.allowed) return false
        intent = { ...intent, retiredEndpoint: endpoint }; return true
    })
    mocks.markWebPushRetiring.mockImplementation(async (previous: WebPushIntent, endpoint: string) => {
        if (previous.revision !== intent.revision) return false
        intent = { ...intent, retiringEndpoint: endpoint }; return true
    })
    mocks.clearWebPushRetiring.mockImplementation(async (previous: WebPushIntent, endpoint: string) => {
        if (previous.revision !== intent.revision || intent.retiringEndpoint !== endpoint) return false
        intent = { ...intent }
        delete intent.retiringEndpoint
        return true
    })
    current = null
    permission = 'default'
    mocks.apiPost.mockImplementation(async (path: string, body: { endpoint?: string }, options?: { beforeSend?: () => Promise<void> }) => {
        await options?.beforeSend?.()
        calls.push(path)
        if (path === '/profile/web-push/unsubscribe') {
            server.delete(body.endpoint ?? '')
            serverKeys.delete(body.endpoint ?? '')
            return { ok: true, applied: true, generation: 1, revocationCredential: 'B'.repeat(43) }
        }
        if (body.endpoint) {
            server.set(body.endpoint, mocks.sessionOwner() ?? '')
            serverKeys.set(body.endpoint, { p256dh: (body as { p256dh?: string }).p256dh ?? '', auth: (body as { auth?: string }).auth ?? '' })
        }
        return { ok: true, applied: true, generation: (authorities.get(body.endpoint ?? '')?.generation ?? 0) + 1, revocationCredential: 'B'.repeat(43) }
    })
    mocks.apiReadPost.mockImplementation(async (path: string, body: { endpoint?: string; p256dh?: string; auth?: string }) => {
        if (path === '/profile/web-push/config') {
            calls.push(path)
            return { ok: true, publicKey: PUBLIC_KEY }
        }
        const stored = serverKeys.get(body.endpoint ?? '')
        return {
            ok: true,
            registered: server.get(body.endpoint ?? '') === mocks.sessionOwner()
                && stored?.p256dh === body.p256dh && stored?.auth === body.auth,
        }
    })
    installBrowser()
})

afterEach(() => {
    vi.unstubAllGlobals()
})

const LOGOUT = { ownerId: 'owner-a', accessToken: 'signed-out-access' }
const afterLocalSignOut = () => mocks.sessionOwner.mockReturnValue(null)

describe('web push client', () => {
    it('targets the current subscription for a device test and rechecks it before sending', async () => {
        const { sendTestWebPush } = await load()
        current = fakeSubscription('https://web.push.apple.com/test-device', keyBytes())
        permission = 'granted'
        const result = { sent: 1, pruned: 0, failed: 0 }
        mocks.apiReadPost.mockImplementationOnce(async (_path, _body, options) => {
            await options.beforeSend()
            return result
        })
        await expect(sendTestWebPush()).resolves.toEqual(result)
        expect(mocks.apiReadPost).toHaveBeenCalledExactlyOnceWith('/profile/web-push/test', {
            endpoint: current.endpoint, ...current.toJSON().keys,
        }, expect.objectContaining({ expectedUserId: 'owner-a' }))
        mocks.apiReadPost.mockImplementationOnce(async (_path, _body, options) => {
            current = null
            await options.beforeSend()
            return result
        })
        await expect(sendTestWebPush()).rejects.toThrow(/changed/)
        await expect(sendTestWebPush()).resolves.toEqual({ sent: 0, pruned: 0, failed: 0 })
        expect(mocks.apiReadPost).toHaveBeenCalledTimes(2)
        expect(mocks.apiPost).not.toHaveBeenCalled()
    })

    it('prompts for permission before any network request, then saves the subscription', async () => {
        const { enableWebPush } = await load()
        await expect(enableWebPush()).resolves.toBe('on')
        expect(calls[0]).toBe('requestPermission')
        expect(calls).toEqual(['requestPermission', '/profile/web-push/config', 'subscribe', '/profile/web-push/subscribe'])
        expect(mocks.apiPost).toHaveBeenLastCalledWith('/profile/web-push/subscribe', {
            endpoint: 'https://web.push.apple.com/new',
            p256dh: 'p256dh-key',
            auth: 'auth-key', generation: 0, revocationCredential: 'A'.repeat(43),
        }, expect.objectContaining({ expectedUserId: 'owner-a', beforeSend: expect.any(Function) }))
    })

    it('does not close a new owner intent when the initiating auth action expires during capture', async () => {
        const { detachWebPushFromAccount } = await load()
        let currentAuth = true
        mocks.captureWebPushIntent.mockImplementationOnce(async () => {
            currentAuth = false
            intent = { ...intent, ownerId: 'owner-b', revision: 'new-B' }
            return { ...intent }
        })
        afterLocalSignOut()
        await detachWebPushFromAccount(LOGOUT, () => currentAuth)
        expect(mocks.closeWebPushIntent).not.toHaveBeenCalled()
        expect(intent.allowed).toBe(true)
        expect(intent.ownerId).toBe('owner-b')
        expect(pushManager.getSubscription).not.toHaveBeenCalled()
    })
    it('does not touch subscriptions when shared intent comparison rejects closure', async () => {
        const { detachWebPushFromAccount } = await load()
        mocks.closeWebPushIntent.mockResolvedValueOnce(null)
        afterLocalSignOut()
        await detachWebPushFromAccount(LOGOUT)
        expect(pushManager.getSubscription).not.toHaveBeenCalled()
        expect(mocks.apiPost).not.toHaveBeenCalled()
    })
    it('reports denied permission without subscribing', async () => {
        vi.mocked(Notification.requestPermission).mockImplementationOnce(async () => {
            permission = 'denied'
            return permission
        })
        const { enableWebPush } = await load()
        await expect(enableWebPush()).resolves.toBe('denied')
        expect(pushManager.subscribe).not.toHaveBeenCalled()
    })

    it('reports denied permission when the stored intent belongs to another account', async () => {
        permission = 'denied'
        intent = { ...intent, ownerId: 'owner-b' }
        const { getWebPushStatus } = await load()
        await expect(getWebPushStatus()).resolves.toBe('denied')
    })

    it('reports unavailable when the server has no VAPID key', async () => {
        mocks.apiReadPost.mockImplementation(async () => ({ ok: true, publicKey: null }))
        const { getWebPushStatus } = await load()
        await expect(getWebPushStatus()).resolves.toBe('unavailable')
    })

    it('warms the key during supported status reads and reuses it when enabling', async () => {
        const { getWebPushStatus, enableWebPush } = await load()
        await expect(getWebPushStatus()).resolves.toBe('off')
        await expect(getWebPushStatus()).resolves.toBe('off')
        expect(calls).toEqual(['/profile/web-push/config'])
        await expect(enableWebPush()).resolves.toBe('on')
        expect(calls).toEqual(['/profile/web-push/config', 'requestPermission', 'subscribe', '/profile/web-push/subscribe'])
    })

    it('tells iPhone Safari tabs to install the app first', async () => {
        installBrowser({ push: false, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' })
        const { getWebPushStatus, enableWebPush } = await load()
        await expect(getWebPushStatus()).resolves.toBe('needs-install')
        await expect(enableWebPush()).resolves.toBe('needs-install')
        expect(mocks.apiPost).not.toHaveBeenCalled()
    })

    it('re-syncs an existing subscription on launch and silently replaces a lost one', async () => {
        permission = 'granted'
        const { syncWebPushSubscription } = await load()
        await syncWebPushSubscription()
        expect(pushManager.subscribe).toHaveBeenCalledOnce()
        expect(mocks.apiPost).toHaveBeenLastCalledWith('/profile/web-push/subscribe', expect.objectContaining({
            endpoint: 'https://web.push.apple.com/new',
        }), expect.objectContaining({ expectedUserId: 'owner-a' }))

        current = fakeSubscription('https://web.push.apple.com/existing', keyBytes())
        await syncWebPushSubscription()
        expect(pushManager.subscribe).toHaveBeenCalledOnce()
        expect(mocks.apiPost).toHaveBeenLastCalledWith('/profile/web-push/subscribe', expect.objectContaining({
            endpoint: 'https://web.push.apple.com/existing',
        }), expect.objectContaining({ expectedUserId: 'owner-a' }))
    })

    it('does not create a subscription before the user turns notifications on', async () => {
        permission = 'granted'
        intent = { ...intent, allowed: false, pushEnabled: false, reason: 'disabled' }
        const { getWebPushStatus, syncWebPushSubscription } = await load()
        await expect(getWebPushStatus()).resolves.toBe('off')
        await syncWebPushSubscription()
        expect(pushManager.subscribe).not.toHaveBeenCalled()
        expect(mocks.apiPost).not.toHaveBeenCalled()
    })

    it('ignores a status read that finishes after the device is turned off', async () => {
        permission = 'granted'
        const { enableWebPush, disableWebPush, getWebPushStatus } = await load()
        await expect(enableWebPush()).resolves.toBe('on')
        const subscription = current
        const pending = deferred<{ ok: boolean; registered: boolean }>()
        mocks.apiReadPost.mockClear()
        mocks.apiReadPost.mockReturnValueOnce(pending.promise)
        const status = getWebPushStatus()
        await vi.waitFor(() => expect(mocks.apiReadPost).toHaveBeenCalledOnce())
        await disableWebPush()
        pending.resolve({ ok: true, registered: true })
        await expect(status).resolves.toBe('off')
        expect(subscription?.unsubscribe).toHaveBeenCalled()
        expect(server.size).toBe(0)
    })

    it('reports a dismissed permission prompt so the user can try again', async () => {
        vi.mocked(Notification.requestPermission).mockImplementationOnce(async () => 'default')
        const { enableWebPush } = await load()
        await expect(enableWebPush()).resolves.toBe('dismissed')
        expect(pushManager.subscribe).not.toHaveBeenCalled()
    })

    it('reports needs-install for an iPhone browser tab even when the Push API exists', async () => {
        installBrowser({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' })
        const { getWebPushStatus } = await load()
        await expect(getWebPushStatus()).resolves.toBe('needs-install')
        expect(mocks.apiPost).not.toHaveBeenCalled()
    })

    it('registers the worker on first Home Screen launch instead of reporting unsupported', async () => {
        permission = 'granted'
        intent = { ...intent, allowed: true, pushEnabled: false }
        const serviceWorker = navigator.serviceWorker as unknown as {
            getRegistration: ReturnType<typeof vi.fn>
            register: ReturnType<typeof vi.fn>
        }
        serviceWorker.getRegistration.mockResolvedValueOnce(null)
        const { getWebPushStatus } = await load()
        await expect(getWebPushStatus()).resolves.toBe('off')
        expect(serviceWorker.register).toHaveBeenCalledWith('/sw.js')
    })

    it('requires explicit Enable to replace a subscription minted for a rotated VAPID key', async () => {
        permission = 'granted'
        const stale = fakeSubscription('https://web.push.apple.com/stale', OTHER_KEY_BYTES)
        current = stale
        const { syncWebPushSubscription, enableWebPush } = await load()
        await expect(syncWebPushSubscription()).rejects.toThrow('keys changed')
        expect(stale.unsubscribe).not.toHaveBeenCalled()
        await enableWebPush()
        expect(stale.unsubscribe).toHaveBeenCalled()
        expect(mocks.apiPost).toHaveBeenLastCalledWith('/profile/web-push/subscribe', expect.objectContaining({
            endpoint: 'https://web.push.apple.com/new',
        }), expect.objectContaining({ expectedUserId: 'owner-a' }))
    })

    it('detaches on sign-out but keeps the browser subscription; turning off removes both', async () => {
        permission = 'granted'
        const subscription = fakeSubscription('https://web.push.apple.com/device', keyBytes())
        current = subscription
        const { detachWebPushFromAccount, disableWebPush } = await load()

        afterLocalSignOut()
        await detachWebPushFromAccount(LOGOUT)
        expect(mocks.apiPost).toHaveBeenLastCalledWith('/profile/web-push/unsubscribe', { endpoint: 'https://web.push.apple.com/device' },
            { accessToken: 'signed-out-access', beforeSend: expect.any(Function) })
        expect(subscription.unsubscribe).not.toHaveBeenCalled()

        mocks.sessionOwner.mockReturnValue('owner-a')
        mocks.apiPost.mockRejectedValueOnce(new Error('offline'))
        await expect(disableWebPush()).rejects.toThrow('offline')
        expect(subscription.unsubscribe).toHaveBeenCalled()
    })

    it('revokes local delivery when account detach fails during sign-out', async () => {
        permission = 'granted'
        const subscription = fakeSubscription('https://web.push.apple.com/device', keyBytes())
        current = subscription
        const { detachWebPushFromAccount } = await load()
        mocks.apiPost.mockRejectedValueOnce(new Error('offline'))
        afterLocalSignOut()

        await expect(detachWebPushFromAccount(LOGOUT)).rejects.toThrow('offline')

        expect(subscription.unsubscribe).toHaveBeenCalledOnce()
    })

    it('stops browser delivery locally when no session is usable for server cleanup', async () => {
        permission = 'granted'
        const subscription = fakeSubscription('https://web.push.apple.com/device', keyBytes())
        current = subscription
        const { detachWebPushFromAccount } = await load()
        afterLocalSignOut()

        await expect(detachWebPushFromAccount({ ownerId: 'owner-a', accessToken: null })).rejects.toThrow('needs a session')

        expect(mocks.apiPost).not.toHaveBeenCalled()
        expect(subscription.unsubscribe).toHaveBeenCalledOnce()
    })

    it('leaves notifications alone once another account signed in on this tab', async () => {
        permission = 'granted'
        const subscription = fakeSubscription('https://web.push.apple.com/device', keyBytes())
        current = subscription
        const { detachWebPushFromAccount } = await load()
        mocks.sessionOwner.mockReturnValue('owner-b')

        await detachWebPushFromAccount(LOGOUT)

        expect(mocks.closeWebPushIntent).not.toHaveBeenCalled()
        expect(mocks.apiPost).not.toHaveBeenCalled()
        expect(subscription.unsubscribe).not.toHaveBeenCalled()
        mocks.sessionOwner.mockReturnValue('owner-a')
    })

    it('is a no-op without the Push API (native)', async () => {
        vi.stubGlobal('navigator', { product: 'ReactNative' })
        vi.stubGlobal('window', {})
        const { syncWebPushSubscription, detachWebPushFromAccount, getWebPushStatus } = await load()
        await syncWebPushSubscription()
        await detachWebPushFromAccount(LOGOUT)
        await expect(getWebPushStatus()).resolves.toBe('unsupported')
        expect(mocks.apiPost).not.toHaveBeenCalled()
    })
})

describe('web push ownership admission', () => {
    it('reports on only when the browser keeps the subscription and the server holds it', async () => {
        permission = 'granted'
        current = fakeSubscription('https://web.push.apple.com/existing', keyBytes())
        intent = { ...intent, pushEnabled: false }
        const { getWebPushStatus, enableWebPush } = await load()
        await expect(getWebPushStatus()).resolves.toBe('off')
        await expect(enableWebPush()).resolves.toBe('on')
        await expect(getWebPushStatus()).resolves.toBe('on')
        server.delete(current!.endpoint)
        await expect(getWebPushStatus()).resolves.toBe('on')
        expect(server.get(current!.endpoint)).toBe('owner-a')
        intent = { ...intent, pushEnabled: false }
        server.delete(current!.endpoint)
        await expect(getWebPushStatus()).resolves.toBe('off')
    })

    it('re-registers silently after a lost reply instead of showing on first', async () => {
        permission = 'granted'
        current = fakeSubscription('https://web.push.apple.com/existing', keyBytes())
        authorities.set(current.endpoint, { generation: 1, ownerId: 'owner-a', revocationCredential: 'A'.repeat(43) })
        const normal = mocks.apiPost.getMockImplementation()!
        let failed = false
        mocks.apiPost.mockImplementation(async (...args) => {
            if (args[0] === '/profile/web-push/subscribe' && !failed) {
                failed = true
                expect(authorities.get(current!.endpoint)?.ownerId).toBeNull()
                throw new Error('reply lost')
            }
            return normal(...args)
        })
        const { syncWebPushSubscription, getWebPushStatus } = await load()
        await expect(syncWebPushSubscription()).rejects.toThrow('reply lost')
        await expect(getWebPushStatus()).resolves.toBe('on')
        expect(server.get('https://web.push.apple.com/existing')).toBe('owner-a')
    })

    it('repairs stale server keys before reporting on', async () => {
        permission = 'granted'
        const { enableWebPush, getWebPushStatus } = await load()
        await expect(enableWebPush()).resolves.toBe('on')
        const endpoint = current!.endpoint
        const fresh = serverKeys.get(endpoint)!
        serverKeys.set(endpoint, { p256dh: 'stale-p256dh', auth: 'stale-auth' })
        await expect(getWebPushStatus()).resolves.toBe('on')
        expect(serverKeys.get(endpoint)).toEqual(fresh)
        expect(mocks.apiReadPost).toHaveBeenLastCalledWith('/profile/web-push/status',
            { endpoint, p256dh: fresh.p256dh, auth: fresh.auth },
            expect.objectContaining({ expectedUserId: 'owner-a' }))
        expect(mocks.apiPost.mock.calls.some(([path, body]) => path === '/profile/web-push/subscribe'
            && (body as { p256dh?: string }).p256dh === fresh.p256dh
            && (body as { auth?: string }).auth === fresh.auth)).toBe(true)
    })

    it('never reports on when the browser drops the subscription while saving', async () => {
        permission = 'granted'
        const normal = pushManager.subscribe.getMockImplementation()!
        const getSubscription = pushManager.getSubscription.getMockImplementation()!
        let dropped = false
        pushManager.subscribe.mockImplementationOnce(async () => {
            const subscription = await normal()
            dropped = true
            return subscription
        })
        pushManager.getSubscription.mockImplementation(async () => dropped ? null : current)
        try {
            const { enableWebPush } = await load()
            await expect(enableWebPush()).rejects.toThrow('did not keep')
        } finally {
            pushManager.getSubscription.mockImplementation(getSubscription)
        }
    })

    it('never reports on when the server still lacks the registration', async () => {
        permission = 'granted'
        const normal = mocks.apiReadPost.getMockImplementation()!
        mocks.apiReadPost.mockImplementation(async (...args: Parameters<typeof mocks.apiReadPost>) =>
            args[0] === '/profile/web-push/status' ? { ok: true, registered: false } : normal(...args))
        const { enableWebPush } = await load()
        await expect(enableWebPush()).rejects.toThrow('did not keep')
    })

    it('enables against an api without the status route using the subscribe receipt', async () => {
        permission = 'granted'
        failStatus(404)
        mocks.saveWebPushAuthority.mockResolvedValue(undefined)
        const { enableWebPush } = await load()
        await expect(enableWebPush()).resolves.toBe('on')
        expect(mocks.apiPost.mock.calls.some(([path]) => path === '/profile/web-push/subscribe')).toBe(true)
    })

    it('re-saves once and reports on against a missing status route when a pruned server row needs recreation', async () => {
        permission = 'granted'
        current = fakeSubscription('https://web.push.apple.com/existing', keyBytes())
        intent = { ...intent, pushEnabled: true }
        authorities.set(current.endpoint, {
            generation: 1, ownerId: 'owner-a', revocationCredential: 'A'.repeat(43),
            subscriptionKeys: { p256dh: 'p256dh-key', auth: 'auth-key' }, savedAt: Date.now(),
        })
        failStatus(404)
        const { getWebPushStatus } = await load()
        await expect(getWebPushStatus()).resolves.toBe('on')
        expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe')).toHaveLength(1)
        expect(server.get(current.endpoint)).toBe('owner-a')
    })

    it('reports off against a missing status route without a stored subscribe receipt', async () => {
        permission = 'granted'
        current = fakeSubscription('https://web.push.apple.com/existing', keyBytes())
        intent = { ...intent, pushEnabled: false }
        failStatus(404)
        const { getWebPushStatus } = await load()
        await expect(getWebPushStatus()).resolves.toBe('off')
        expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe')).toEqual([])
    })

    it('re-saves against a missing status route when notifications are enabled', async () => {
        permission = 'granted'
        current = fakeSubscription('https://web.push.apple.com/existing', keyBytes())
        intent = { ...intent, pushEnabled: true }
        failStatus(404)
        const { getWebPushStatus } = await load()
        await expect(getWebPushStatus()).resolves.toBe('on')
        expect(mocks.apiPost.mock.calls.some(([path]) => path === '/profile/web-push/subscribe')).toBe(true)
    })

    it('keeps notifications off when the status route fails for another reason', async () => {
        permission = 'granted'
        current = fakeSubscription('https://web.push.apple.com/existing', keyBytes())
        intent = { ...intent, pushEnabled: true }
        failStatus(500)
        const { getWebPushStatus } = await load()
        await expect(getWebPushStatus()).resolves.toBe('off')
        expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe')).toEqual([])
    })

    it('keeps notifications off when a database error maps to a 404', async () => {
        permission = 'granted'
        current = fakeSubscription('https://web.push.apple.com/existing', keyBytes())
        intent = { ...intent, pushEnabled: true }
        failStatus(404, 'PGRST116')
        const { getWebPushStatus } = await load()
        await expect(getWebPushStatus()).resolves.toBe('off')
        expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe')).toEqual([])
    })

    it('does not admit restored auth or Enable after shared logout closure', async () => {
        permission = 'granted'
        current = fakeSubscription('https://web.push.apple.com/existing', keyBytes())
        intent = { ...intent, reason: 'logout', allowed: false }
        const { syncWebPushSubscription, enableWebPush } = await load()
        await syncWebPushSubscription()
        expect(mocks.apiPost).not.toHaveBeenCalled()
        await expect(enableWebPush()).rejects.toThrow('Sign in again')
        expect(pushManager.subscribe).not.toHaveBeenCalled()
    })

    it('withholds replacement authority when durable logout closure fails', async () => {
        permission = 'granted'
        const subscription = fakeSubscription('https://web.push.apple.com/existing', keyBytes())
        current = subscription
        mocks.closeWebPushIntent.mockRejectedValueOnce(new Error('storage unavailable'))
        const { detachWebPushFromAccount } = await load()
        afterLocalSignOut()
        await expect(detachWebPushFromAccount(LOGOUT)).rejects.toThrow('storage unavailable')
        expect(mocks.apiPost).toHaveBeenCalledWith('/profile/web-push/unsubscribe', expect.any(Object), expect.any(Object))
        expect(mocks.saveWebPushAuthority).not.toHaveBeenCalled()
        expect(subscription.unsubscribe).toHaveBeenCalledOnce()
        mocks.sessionOwner.mockReturnValue('owner-a')
    })

    it('stops an Enable permission wait when the account changes', async () => {
        let release!: (permission: NotificationPermission) => void
        vi.mocked(Notification.requestPermission).mockReturnValueOnce(new Promise((resolve) => { release = resolve }))
        const { enableWebPush } = await load()
        const pending = enableWebPush()
        mocks.sessionOwner.mockReturnValue('owner-b')
        release('granted')
        await expect(pending).rejects.toThrow('action changed')
        expect(mocks.apiPost).not.toHaveBeenCalled()
        expect(pushManager.subscribe).not.toHaveBeenCalled()
    })

    it('does not dispatch a registration when its pending marker cannot be saved', async () => {
        permission = 'granted'
        current = fakeSubscription('https://web.push.apple.com/existing', keyBytes())
        mocks.readWebPushAuthority.mockRejectedValueOnce(new Error('write denied'))
        const { syncWebPushSubscription } = await load()
        await expect(syncWebPushSubscription()).rejects.toThrow('write denied')
        expect(mocks.apiPost.mock.calls.some(([path]) => path === '/profile/web-push/subscribe')).toBe(false)
    })

    it('rejects reuse of a retired endpoint when the browser first reports no subscription', async () => {
        permission = 'granted'
        const endpoint = 'https://web.push.apple.com/new'
        intent = { ...intent, allowed: false, reason: 'disabled', retiredEndpoint: endpoint }
        current = null
        const { enableWebPush } = await load()
        await expect(enableWebPush()).rejects.toThrow('kept the old')
        expect(mocks.apiPost.mock.calls.some(([path]) => path === '/profile/web-push/subscribe')).toBe(false)
    })

    it('does not let an older disable unsubscribe a later admitted endpoint', async () => {
        permission = 'granted'
        const old = fakeSubscription('https://web.push.apple.com/old', keyBytes())
        current = old
        let release!: () => void
        const held = new Promise<void>((resolve) => { release = resolve })
        const normal = mocks.saveWebPushAuthority.getMockImplementation()!
        mocks.saveWebPushAuthority.mockImplementationOnce(async (...args) => { await normal(...args); await held })
        const { disableWebPush, enableWebPush } = await load()
        const pending = disableWebPush()
        await vi.waitFor(() => expect(mocks.saveWebPushAuthority).toHaveBeenCalledOnce())
        await expect(enableWebPush()).resolves.toBe('on')
        release()
        await pending
        expect(old.unsubscribe).toHaveBeenCalledOnce()
        expect(current?.endpoint).toBe('https://web.push.apple.com/new')
    })
})

it('keeps an owned unchanged subscription on without rotating authority during sync', async () => {
    const { enableWebPush, syncWebPushSubscription, getWebPushStatus } = await load()
    await enableWebPush()
    const authority = authorities.get(current!.endpoint)
    const posts = mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe').length
    await syncWebPushSubscription()
    await syncWebPushSubscription()
    expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe')).toHaveLength(posts)
    expect(authorities.get(current!.endpoint)).toEqual(authority)
    await expect(getWebPushStatus()).resolves.toBe('on')
})

it('saves subscription keys that change on an owned endpoint', async () => {
    const { enableWebPush, syncWebPushSubscription } = await load()
    await enableWebPush()
    const endpoint = current!.endpoint
    const generation = authorities.get(endpoint)!.generation
    current!.toJSON = () => ({ keys: { p256dh: 'changed-key', auth: 'changed-auth' } })
    await syncWebPushSubscription()
    expect(mocks.apiPost).toHaveBeenLastCalledWith('/profile/web-push/subscribe', expect.objectContaining({
        endpoint, p256dh: 'changed-key', auth: 'changed-auth', generation,
    }), expect.any(Object))
    expect(authorities.get(endpoint)?.generation).toBe(generation + 1)
})

it('recovers a lost registration response by replacing stale authority on the next read', async () => {
    permission = 'granted'
    const old = fakeSubscription('https://web.push.apple.com/lost', keyBytes())
    current = old
    const normal = mocks.apiPost.getMockImplementation()!
    let failed = false
    mocks.apiPost.mockImplementation(async (...args) => {
        if (args[0] === '/profile/web-push/subscribe' && !failed) { failed = true; throw new Error('reply lost') }
        if (args[0] === '/profile/web-push/subscribe' && args[1].endpoint === old.endpoint) {
            throw Object.assign(new Error('stale authority'), { code: 'WEB_PUSH_STALE' })
        }
        return normal(...args)
    })
    const { syncWebPushSubscription, getWebPushStatus } = await load()
    await expect(syncWebPushSubscription()).rejects.toThrow('reply lost')
    await expect(getWebPushStatus()).resolves.toBe('on')
    await syncWebPushSubscription()
    expect(old.unsubscribe).toHaveBeenCalledOnce()
    expect(current?.endpoint).toBe('https://web.push.apple.com/new')
})

it.each(['expired', 'missing', 'future'] as const)('renews an unchanged subscription with a %s saved time', async age => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    try {
        const { enableWebPush, syncWebPushSubscription } = await load()
        await enableWebPush()
        const endpoint = current!.endpoint
        const authority = authorities.get(endpoint)!
        expect(authority.savedAt).toBe(Date.now())
        authorities.set(endpoint, { ...authority, savedAt: age === 'missing' ? undefined
            : Date.now() + (age === 'future' ? 1 : -7 * 24 * 60 * 60 * 1000) })
        await syncWebPushSubscription()
        expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe')).toHaveLength(2)
        expect(authorities.get(endpoint)?.savedAt).toBe(Date.now())
        await syncWebPushSubscription()
        expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe')).toHaveLength(2)
    } finally { vi.restoreAllMocks() }
})

describe('web push sign-in admission', () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

    it('does not admit a previous-version ownerless initial intent on sign-in', async () => {
        permission = 'granted'
        intent = { revision: 'legacy-initial', ownerId: null, allowed: false, pushEnabled: true, reason: 'initial' }
        const { prepareWebPushLogin, completeWebPushLogin } = await load()
        const previous = await prepareWebPushLogin()
        await completeWebPushLogin(previous, 'owner-a')
        await settle()
        expect(intent).toMatchObject({ ownerId: 'owner-a', allowed: false, pushEnabled: false })
        expect(pushManager.subscribe).not.toHaveBeenCalled()
        expect(calls).toEqual([])
        expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe')).toEqual([])
    })

    it('keeps the same account enrolled when it signs back in on its own device', async () => {
        permission = 'granted'
        intent = { revision: 'signed-out', ownerId: 'owner-a', allowed: false, pushEnabled: true, reason: 'logout' }
        current = fakeSubscription('https://web.push.apple.com/existing', keyBytes())
        server.set(current.endpoint, 'owner-a')
        const { prepareWebPushLogin, completeWebPushLogin } = await load()
        const previous = await prepareWebPushLogin()
        await completeWebPushLogin(previous, 'owner-a')
        await settle()
        expect(intent.allowed).toBe(true)
        expect(pushManager.subscribe).not.toHaveBeenCalled()
        expect(mocks.apiPost.mock.calls.some(([path]) => path === '/profile/web-push/subscribe')).toBe(true)
        expect(server.get('https://web.push.apple.com/existing')).toBe('owner-a')
    })

    it('does not admit a previous account intent for a different sign-in', async () => {
        permission = 'granted'
        intent = { revision: 'signed-out', ownerId: 'owner-b', allowed: false, pushEnabled: true, reason: 'logout' }
        const { prepareWebPushLogin, completeWebPushLogin } = await load()
        const previous = await prepareWebPushLogin()
        await completeWebPushLogin(previous, 'owner-a')
        await settle()
        expect(intent).toMatchObject({ ownerId: 'owner-a', allowed: false, pushEnabled: false })
        expect(pushManager.subscribe).not.toHaveBeenCalled()
        expect(calls).toEqual([])
    })

    it('retires the previous account device when an expired session is replaced', async () => {
        permission = 'granted'
        const { enableWebPush, prepareWebPushLogin, completeWebPushLogin, getWebPushStatus } = await load()
        await expect(enableWebPush()).resolves.toBe('on')
        const subscription = current!
        expect(server.get(subscription.endpoint)).toBe('owner-a')

        mocks.sessionOwner.mockReturnValue('owner-b')
        mocks.sessionGeneration.mockReturnValue(2)
        const previous = await prepareWebPushLogin()
        await completeWebPushLogin(previous, 'owner-b')

        expect(subscription.unsubscribe).toHaveBeenCalledOnce()
        expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/revoke')).toEqual([])
        expect(server.get(subscription.endpoint)).toBe('owner-a')
        expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe')).toHaveLength(1)
        expect(intent).toMatchObject({ ownerId: 'owner-b', allowed: false, pushEnabled: false })
        await expect(getWebPushStatus()).resolves.toBe('off')
    })

    it('does not confirm a subscription the browser dropped during the server read', async () => {
        permission = 'granted'
        const { enableWebPush, getWebPushStatus } = await load()
        await expect(enableWebPush()).resolves.toBe('on')
        const pending = deferred<{ ok: boolean; registered: boolean }>()
        mocks.apiReadPost.mockClear()
        mocks.apiReadPost.mockReturnValueOnce(pending.promise)
        const status = getWebPushStatus()
        await vi.waitFor(() => expect(mocks.apiReadPost).toHaveBeenCalledOnce())
        current = null
        pending.resolve({ ok: true, registered: true })
        await expect(status).resolves.toBe('off')
    })

    it('retries a failed previous-owner unsubscribe on the next app start', async () => {
        permission = 'granted'
        const { enableWebPush, prepareWebPushLogin, completeWebPushLogin, syncWebPushSubscription } = await load()
        await expect(enableWebPush()).resolves.toBe('on')
        const subscription = current!
        subscription.unsubscribe.mockRejectedValueOnce(new Error('unsubscribe failed'))

        mocks.sessionOwner.mockReturnValue('owner-b')
        mocks.sessionGeneration.mockReturnValue(2)
        const previous = await prepareWebPushLogin()
        await completeWebPushLogin(previous, 'owner-b')

        expect(intent).toMatchObject({
            ownerId: 'owner-b', allowed: false, retiringEndpoint: subscription.endpoint,
        })
        expect(subscription.unsubscribe).toHaveBeenCalledTimes(1)
        expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe')).toHaveLength(1)

        await expect(syncWebPushSubscription()).resolves.toBeUndefined()
        expect(subscription.unsubscribe).toHaveBeenCalledTimes(2)
        expect(intent.retiringEndpoint).toBeUndefined()
        expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe')).toHaveLength(1)
    })

    it('keeps the next account off while the previous subscription is still held', async () => {
        permission = 'granted'
        const { enableWebPush, prepareWebPushLogin, completeWebPushLogin, getWebPushStatus } = await load()
        await expect(enableWebPush()).resolves.toBe('on')
        const subscription = current!
        subscription.unsubscribe.mockRejectedValue(new Error('unsubscribe failed'))

        mocks.sessionOwner.mockReturnValue('owner-b')
        mocks.sessionGeneration.mockReturnValue(2)
        const previous = await prepareWebPushLogin()
        await completeWebPushLogin(previous, 'owner-b')

        await expect(getWebPushStatus()).resolves.toBe('off')
        expect(intent).toMatchObject({
            ownerId: 'owner-b', allowed: false, retiringEndpoint: subscription.endpoint,
        })
        await expect(enableWebPush()).rejects.toThrow()
        await expect(getWebPushStatus()).resolves.toBe('off')
        expect(mocks.apiPost.mock.calls.filter(([path]) => path === '/profile/web-push/subscribe')).toHaveLength(1)
        expect(server.get(subscription.endpoint)).toBe('owner-a')
    })
})

describe('web push intent admission decisions', () => {
    function fakeIndexedDb() {
        const data = new Map<string, unknown>()
        const store = {
            get: (key: string) => {
                const request = { result: undefined as unknown, onsuccess: null as (() => void) | null }
                queueMicrotask(() => { request.result = data.get(key); request.onsuccess?.() })
                return request
            },
            put: (value: unknown, key: string) => { data.set(key, structuredClone(value)) },
        }
        const transaction = () => {
            const tx = {
                oncomplete: null as (() => void) | null,
                onabort: null as (() => void) | null,
                onerror: null as (() => void) | null,
                objectStore: () => store,
            }
            queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()))
            return tx
        }
        const db = {
            onversionchange: null as (() => void) | null,
            close: () => {},
            createObjectStore: () => ({}),
            transaction,
        }
        return {
            open: () => {
                const request = {
                    result: undefined as unknown,
                    onsuccess: null as (() => void) | null,
                    onerror: null as (() => void) | null,
                    onupgradeneeded: null as (() => void) | null,
                }
                queueMicrotask(() => { request.result = db; request.onsuccess?.() })
                return request
            },
            seed: (value: WebPushIntent) => data.set('intent', structuredClone(value)),
        }
    }

    async function realState(seed?: WebPushIntent) {
        vi.resetModules()
        const indexedDb = fakeIndexedDb()
        if (seed) indexedDb.seed(seed)
        vi.stubGlobal('indexedDB', indexedDb)
        return vi.importActual<typeof import('@/lib/web-push-state')>('@/lib/web-push-state')
    }

    it('admits a same-owner login only while opt-in is stored', async () => {
        const state = await realState()
        const initial = await state.captureWebPushIntent()
        const enabled = await state.admitWebPushIntent(initial, 'owner-a', 'enable')
        expect(enabled).toMatchObject({ ownerId: 'owner-a', allowed: true, pushEnabled: true })
        const relogin = await state.admitWebPushIntent(enabled!, 'owner-a', 'login')
        expect(relogin).toMatchObject({ ownerId: 'owner-a', allowed: true, pushEnabled: true })
        const disabled = await state.closeWebPushIntent('owner-a', 'disabled', relogin!, () => true)
        const offLogin = await state.admitWebPushIntent(disabled!, 'owner-a', 'login')
        expect(offLogin).toMatchObject({ ownerId: 'owner-a', allowed: false, pushEnabled: false })
        const reenabled = await state.admitWebPushIntent(offLogin!, 'owner-a', 'enable')
        expect(reenabled).toMatchObject({ ownerId: 'owner-a', allowed: true, pushEnabled: true })
    })

    it('does not admit another owner on login', async () => {
        const state = await realState()
        const initial = await state.captureWebPushIntent()
        const enabled = await state.admitWebPushIntent(initial, 'owner-a', 'enable')
        const switched = await state.admitWebPushIntent(enabled!, 'owner-b', 'login')
        expect(switched).toMatchObject({ ownerId: 'owner-b', allowed: false, pushEnabled: false })
    })

    it('does not admit an ownerless opt-in on login', async () => {
        const legacy = { revision: 'legacy-ownerless', ownerId: null, allowed: false, pushEnabled: true, reason: 'initial' as const }
        const state = await realState(legacy)
        const login = await state.admitWebPushIntent(legacy, 'owner-a', 'login')
        expect(login).toMatchObject({ ownerId: 'owner-a', allowed: false, pushEnabled: false })
    })
})
