// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useWebPushNotifications } from '@/hooks/use-web-push-notifications'
import { LEAGUE_TABS, parseLeagueTab } from '@/lib/league/tabs'
import { webPushPayload } from '@/supabase/functions/_shared/webPushDelivery'

const sync = vi.hoisted(() => vi.fn(async () => {}))
const dismissTo = vi.hoisted(() => vi.fn())
vi.mock('@/lib/web-push', () => ({ syncWebPushSubscription: sync }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'local-owner' } }) }))
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ dismissTo, setParams: vi.fn() }), useGlobalSearchParams: () => ({}) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ memberships: [], current: null, setCurrent: vi.fn(), membershipValidated: true }) }))

let mounted: RenderResult | undefined
afterEach(async () => {
    if (mounted) await act(async () => mounted!.unmount())
    mounted = undefined
    vi.unstubAllGlobals()
    sync.mockReset().mockResolvedValue(undefined)
    dismissTo.mockReset()
})

type WorkerEvent = { waitUntil: (promise: Promise<unknown>) => void }

function pushWorker(open: boolean, owner = 'local-owner') {
    const listeners = new Map<string, (event: WorkerEvent) => void>()
    const dispatch = (type: string, event: object) => {
        const jobs: Promise<unknown>[] = []
        listeners.get(type)!({ ...event, waitUntil: job => jobs.push(job) })
        return Promise.all(jobs)
    }
    const posted = Promise.withResolvers<void>()
    const serviceWorker = new EventTarget()
    const origin = 'http://127.0.0.1'
    const client = {
        id: 'window-1', url: origin, focus: async () => {},
        postMessage(data: unknown) {
            posted.resolve()
            const message = new MessageEvent('message', { data })
            Object.defineProperty(message, 'source', { value: controller })
            serviceWorker.dispatchEvent(message)
        },
    }
    const controller = { postMessage: (data: unknown) => dispatch('message', { source: client, data }) }
    vi.stubGlobal('navigator', { onLine: true, serviceWorker: Object.assign(serviceWorker, { controller, ready: Promise.resolve({ active: controller }) }) })
    const openWindow = vi.fn()
    const showNotification = vi.fn(async (_title: string, _options: NotificationOptions) => {})
    const self = {
        registration: { showNotification },
        location: { origin },
        addEventListener: (name: string, fn: (event: WorkerEvent) => void) => listeners.set(name, fn),
        clients: { matchAll: async () => open ? [client] : [], openWindow },
    }
    const cache = {
        match: async () => new Response(owner),
        put: async (_key: string, response: Response) => { owner = await response.text() },
        delete: async () => { owner = '' },
    }
    new Function('self', 'caches', readFileSync('public/sw.js', 'utf8'))(self, { open: async () => cache })
    const click = (url: string) => dispatch('notificationclick', { notification: { data: { userId: owner, url }, close: vi.fn() } })
    const tapPush = async (payload: unknown) => {
        await dispatch('push', { data: { json: () => payload } })
        const [, options] = showNotification.mock.calls[0]
        await dispatch('notificationclick', { notification: { ...options, close: vi.fn() } })
    }
    return { click, posted: posted.promise, openWindow, tapPush }
}

it.each(['local-owner', 'previous-owner'])('routes a startup tap for %s once after mount, then handles mounted taps', async owner => {
    const worker = pushWorker(true, owner)
    const pending = worker.click('/trades?tradeId=first')
    await worker.posted
    expect(dismissTo).not.toHaveBeenCalled()
    function Probe() { useWebPushNotifications(); return null }
    await act(async () => { mounted = renderDetached(createElement(Probe)) })
    await pending
    await act(async () => { await worker.click('/players?section=waivers') })
    expect(dismissTo.mock.calls).toEqual([
        [owner === 'local-owner' ? '/trades?tradeId=first' : '/'],
        ['/players?section=waivers'],
    ])
    expect(worker.openWindow).not.toHaveBeenCalled()
})

it('opens a cold commissioner announcement in the named league’s Activity tab', async () => {
    const worker = pushWorker(false)
    await worker.tapPush(webPushPayload({
        title: 'Commissioner announcement', body: 'Draft now', userId: 'local-owner', category: 'league',
        data: { notificationEvent: 'commissioner_announcement', announcementId: 'notice', leagueId: 'league-a' },
    }))
    expect(worker.openWindow).toHaveBeenCalledOnce()
    const url = new URL(worker.openWindow.mock.calls[0][0], 'http://127.0.0.1')
    expect(url.pathname).toBe('/league')
    expect(url.searchParams.get('league')).toBe('league-a')
    const tab = parseLeagueTab(url.searchParams.get('tab'))
    expect(LEAGUE_TABS.find(item => item.key === tab)?.label).toBe('Activity')
})

it('reconciles rotated subscriptions on worker messages and reconnect, then removes listeners', async () => {
    const window = new EventTarget()
    const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    const serviceWorker = new EventTarget()
    const navigator = { onLine: true, serviceWorker }
    vi.stubGlobal('window', window)
    vi.stubGlobal('document', document)
    vi.stubGlobal('navigator', navigator)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    function Probe() { useWebPushNotifications(); return null }
    await act(async () => { mounted = renderDetached(createElement(Probe)) })
    expect(sync).toHaveBeenCalledTimes(1)
    await act(async () => { serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'PANCAKE_PUSH_SUBSCRIPTION_CHANGED' } })) })
    expect(sync).toHaveBeenCalledTimes(2)
    navigator.onLine = false
    await act(async () => { serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'PANCAKE_PUSH_SUBSCRIPTION_CHANGED' } })) })
    expect(sync).toHaveBeenCalledTimes(2)
    navigator.onLine = true
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(sync).toHaveBeenCalledTimes(3)
    await act(async () => mounted!.unmount())
    mounted = undefined
    window.dispatchEvent(new Event('online'))
    expect(sync).toHaveBeenCalledTimes(3)
})
