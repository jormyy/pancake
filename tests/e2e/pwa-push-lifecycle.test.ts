// @vitest-environment happy-dom
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useWebPushNotifications } from '@/hooks/use-web-push-notifications'

const sync = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/web-push', () => ({ syncWebPushSubscription: sync }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'local-owner' } }) }))
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: vi.fn(), setParams: vi.fn() }), useGlobalSearchParams: () => ({}) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ memberships: [], current: null, setCurrent: vi.fn(), membershipValidated: true }) }))

let mounted: RenderResult | undefined
afterEach(async () => {
    if (mounted) await act(async () => mounted!.unmount())
    mounted = undefined
    vi.unstubAllGlobals()
    sync.mockReset().mockResolvedValue(undefined)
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
