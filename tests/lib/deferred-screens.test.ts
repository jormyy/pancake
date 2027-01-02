import { afterEach, describe, expect, it, vi } from 'vitest'


import {
    deferredChangePassword,
    deferredClaimPlayer,
    deferredCommissionerSettings,
    deferredCreateLeague,
    deferredDraft,
    deferredDraftRoom,
    deferredJoinLeague,
    deferredLeague,
    deferredLineup,
    deferredMatchup,
    deferredNotificationSettings,
    deferredPlayerDetail,
    deferredPlayers,
    deferredProfile,
    deferredProposeTrade,
    deferredRookieDraftRoom,
    deferredRoster,
    deferredTeamRoster,
    deferredTimeline,
    deferredTrades,
    getDeferredScreenForPathname,
    preloadAuthenticatedScreens,
    preloadDeferredScreenForPathname,
} from '@/lib/deferred-screens'

const screens = [
    deferredLeague, deferredRoster, deferredTrades, deferredPlayers, deferredProfile, deferredDraft,
    deferredMatchup, deferredTeamRoster, deferredClaimPlayer, deferredLineup, deferredProposeTrade,
    deferredCommissionerSettings, deferredDraftRoom, deferredRookieDraftRoom, deferredPlayerDetail,
    deferredTimeline, deferredCreateLeague, deferredJoinLeague, deferredChangePassword, deferredNotificationSettings,
]
const ahead = [
    deferredLeague, deferredRoster, deferredTrades, deferredPlayers, deferredPlayerDetail, deferredMatchup, deferredLineup,
    deferredTeamRoster, deferredClaimPlayer, deferredProposeTrade, deferredProfile, deferredNotificationSettings, deferredTimeline,
]

const routes = [
    ['/draft', deferredDraft],
    ['/timeline', deferredTimeline],
    ['/league', deferredLeague],
    ['/roster', deferredRoster],
    ['/trades', deferredTrades],
    ['/players', deferredPlayers],
    ['/profile', deferredProfile],
    ['/lineup', deferredLineup],
    ['/matchup', deferredMatchup],
    ['/team-roster', deferredTeamRoster],
    ['/claim-player', deferredClaimPlayer],
    ['/propose-trade', deferredProposeTrade],
    ['/commissioner-settings', deferredCommissionerSettings],
    ['/draft-room', deferredDraftRoom],
    ['/rookie-draft-room', deferredRookieDraftRoom],
    ['/create-league', deferredCreateLeague],
    ['/join-league', deferredJoinLeague],
    ['/change-password', deferredChangePassword],
    ['/notification-settings', deferredNotificationSettings],
    ['/player/123', deferredPlayerDetail],
] as const

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

const idleCallbacks: (() => void)[] = []

const originalIdle = globalThis.requestIdleCallback

const installIdle = () => {
    idleCallbacks.length = 0
    Object.assign(globalThis, {
        requestIdleCallback: (callback: () => void) => {
            idleCallbacks.push(callback)
            return idleCallbacks.length
        },
        cancelIdleCallback: () => undefined,
    })
}

afterEach(() => {
    vi.restoreAllMocks()
    if (originalIdle) Object.assign(globalThis, { requestIdleCallback: originalIdle })
    else {
        delete (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback
        delete (globalThis as { cancelIdleCallback?: unknown }).cancelIdleCallback
    }
    delete (globalThis as { window?: unknown }).window
})

describe('getDeferredScreenForPathname', () => {
    it.each(routes)('maps %s to its deferred screen', (pathname, screen) => {
        expect(getDeferredScreenForPathname(pathname)).toBe(screen)
    })

    it('normalizes trailing slashes and group prefixes', () => {
        expect(getDeferredScreenForPathname('/draft/')).toBe(deferredDraft)
        expect(getDeferredScreenForPathname('/(tabs)/draft')).toBe(deferredDraft)
        expect(getDeferredScreenForPathname('/(modals)/timeline/')).toBe(deferredTimeline)
        expect(getDeferredScreenForPathname('/player/abc?tab=stats')).toBe(deferredPlayerDetail)
    })

    it('returns null for public and unknown routes', () => {
        for (const pathname of ['/', '/sign-in', '/sign-up', '/unknown', '/player']) {
            expect(getDeferredScreenForPathname(pathname)).toBeNull()
        }
    })
})

describe('preloadDeferredScreenForPathname', () => {
    it('preloads the deferred screen for the active route', async () => {
        const preload = vi.spyOn(deferredTimeline, 'preload').mockResolvedValue(undefined as never)
        await preloadDeferredScreenForPathname('/timeline/')
        expect(preload).toHaveBeenCalledTimes(1)
    })

    it('does nothing for routes without a deferred screen', async () => {
        const preload = vi.spyOn(deferredTimeline, 'preload').mockResolvedValue(undefined as never)
        await preloadDeferredScreenForPathname('/sign-in')
        expect(preload).not.toHaveBeenCalled()
    })
})

describe('preloadAuthenticatedScreens', () => {
    const callOrder: unknown[] = []
    const spyOnScreens = () => new Map(screens.map(screen => [screen, vi.spyOn(screen, 'preload').mockImplementation(() => {
        callOrder.push(screen)
        return Promise.resolve(undefined as never)
    })]))

    it('preloads the priority route first and skips it in the idle queue', async () => {
        installIdle()
        callOrder.length = 0
        const spies = spyOnScreens()
        preloadAuthenticatedScreens('/draft')
        await flush()
        expect(spies.get(deferredDraft)!.mock.calls).toHaveLength(1)
        expect(callOrder).toEqual([deferredDraft])
        expect(idleCallbacks).toHaveLength(1)

        for (let step = 0; step < 25 && idleCallbacks.length > 0; step += 1) {
            idleCallbacks.shift()!()
            await flush()
        }

        const called = screens.filter(screen => spies.get(screen)!.mock.calls.length > 0)
        // The route being opened and every screen that is of use offline; the rest are not downloaded ahead.
        expect(called).toHaveLength(ahead.length + 1)
        expect(callOrder).toEqual([deferredDraft, ...ahead])
    })

    it('uses the browser pathname as the default priority', async () => {
        installIdle()
        Object.defineProperty(globalThis, 'window', { value: { location: { pathname: '/timeline' } }, configurable: true })
        const spies = spyOnScreens()
        preloadAuthenticatedScreens()
        await flush()
        expect(spies.get(deferredTimeline)!.mock.calls).toHaveLength(1)
        expect(idleCallbacks).toHaveLength(1)
    })

    it('starts the idle queue with league when the route is not deferred', async () => {
        installIdle()
        const spies = spyOnScreens()
        preloadAuthenticatedScreens('/sign-in')
        await flush()
        expect(idleCallbacks).toHaveLength(1)
        idleCallbacks.shift()!()
        await flush()
        expect(spies.get(deferredLeague)!.mock.calls).toHaveLength(1)
    })

    it('pauses speculative route downloads while hidden or offline, then resumes once', async () => {
        installIdle()
        const window = new EventTarget()
        const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
        const network = { onLine: true }
        vi.stubGlobal('document', document)
        vi.stubGlobal('window', window)
        vi.stubGlobal('navigator', network)
        const spies = spyOnScreens()
        const cancel = preloadAuthenticatedScreens('/')
        try {
            document.visibilityState = 'hidden'
            idleCallbacks.shift()!()
            expect(spies.get(deferredLeague)).not.toHaveBeenCalled()
            network.onLine = false
            document.visibilityState = 'visible'
            document.dispatchEvent(new Event('visibilitychange'))
            expect(idleCallbacks).toHaveLength(0)
            network.onLine = true
            window.dispatchEvent(new Event('online'))
            window.dispatchEvent(new Event('online'))
            expect(idleCallbacks).toHaveLength(1)
            idleCallbacks.shift()!()
            await flush()
            expect(spies.get(deferredLeague)).toHaveBeenCalledOnce()
        } finally {
            cancel()
            vi.unstubAllGlobals()
        }
    })

    it('stops scheduling after cleanup', async () => {
        installIdle()
        spyOnScreens()
        const cancel = preloadAuthenticatedScreens('/draft')
        cancel()
        await flush()
        expect(idleCallbacks).toHaveLength(0)
    })
})
