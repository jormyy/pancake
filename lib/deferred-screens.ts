import { onLifecycle, readsAllowed } from '@/lib/lifecycle'
import { createDeferredScreen } from '@/lib/deferred-screen'

export const deferredProposeTrade = createDeferredScreen(() => import('@/components/screens/modals/propose-trade'))
export const deferredCommissionerSettings = createDeferredScreen(() => import('@/components/screens/modals/commissioner-settings'))
export const deferredDraftRoom = createDeferredScreen<{ resolvedDraftId?: string }>(() => import('@/components/screens/modals/draft-room'))
export const deferredRookieDraftRoom = createDeferredScreen(() => import('@/components/screens/modals/rookie-draft-room'))
export const deferredLineup = createDeferredScreen(() => import('@/components/screens/modals/lineup'))
export const deferredMatchup = createDeferredScreen(() => import('@/components/screens/modals/matchup'))
export const deferredTeamRoster = createDeferredScreen(() => import('@/components/screens/modals/team-roster'))
export const deferredClaimPlayer = createDeferredScreen(() => import('@/components/screens/modals/claim-player'))
export const deferredTimeline = createDeferredScreen(() => import('@/components/screens/modals/timeline'))
export const deferredCreateLeague = createDeferredScreen(() => import('@/components/screens/modals/create-league'))
export const deferredJoinLeague = createDeferredScreen(() => import('@/components/screens/modals/join-league'))
export const deferredChangePassword = createDeferredScreen(() => import('@/components/screens/modals/change-password'))
export const deferredPlayerDetail = createDeferredScreen(() => import('@/components/screens/player/[id]'))
export const deferredTrades = createDeferredScreen(() => import('@/components/screens/tabs/trades'))
export const deferredPlayers = createDeferredScreen(() => import('@/components/screens/tabs/players'))
export const deferredLeague = createDeferredScreen(() => import('@/components/screens/tabs/league'))
export const deferredRoster = createDeferredScreen(() => import('@/components/screens/tabs/roster'))
export const deferredDraft = createDeferredScreen(() => import('@/components/screens/tabs/draft'))
export const deferredProfile = createDeferredScreen(() => import('@/components/screens/tabs/profile'))
export const deferredNotificationSettings = createDeferredScreen(() => import('@/components/screens/modals/notification-settings'))

type DeferredScreenPreloader = { preload: () => Promise<unknown> }

// Fetched ahead because they show saved data or keep a change for later without a connection.
// The rest need a connection to do anything, so they download when first opened.
const AUTHENTICATED_SCREENS: DeferredScreenPreloader[] = [
    deferredLeague,
    deferredRoster,
    deferredTrades,
    deferredPlayers,
    deferredPlayerDetail,
    deferredMatchup,
    deferredLineup,
    deferredTeamRoster,
    deferredClaimPlayer,
    deferredProposeTrade,
    deferredProfile,
    deferredNotificationSettings,
    deferredTimeline,
    deferredDraft,
]

const DEFERRED_ROUTE_SCREENS: Record<string, DeferredScreenPreloader> = {
    '/draft': deferredDraft,
    '/timeline': deferredTimeline,
    '/league': deferredLeague,
    '/roster': deferredRoster,
    '/trades': deferredTrades,
    '/players': deferredPlayers,
    '/profile': deferredProfile,
    '/lineup': deferredLineup,
    '/matchup': deferredMatchup,
    '/team-roster': deferredTeamRoster,
    '/claim-player': deferredClaimPlayer,
    '/propose-trade': deferredProposeTrade,
    '/commissioner-settings': deferredCommissionerSettings,
    '/draft-room': deferredDraftRoom,
    '/rookie-draft-room': deferredRookieDraftRoom,
    '/create-league': deferredCreateLeague,
    '/join-league': deferredJoinLeague,
    '/change-password': deferredChangePassword,
    '/notification-settings': deferredNotificationSettings,
}

const PLAYER_ROUTE = /^\/player\/[^/]+$/

const normalizePathname = (pathname: string) => {
    const pathOnly = pathname.split(/[?#]/)[0]
    const rooted = pathOnly.startsWith('/') ? pathOnly : `/${pathOnly}`
    const collapsed = rooted.replace(/\/{2,}/g, '/').replace(/^\/(?:\(tabs\)|\(modals\)|\(auth\))(?=\/|$)/, '')
    if (collapsed.length > 1) return collapsed.replace(/\/+$/, '')
    return '/'
}

export function getDeferredScreenForPathname(pathname: string): DeferredScreenPreloader | null {
    const normalized = normalizePathname(pathname)
    if (normalized === '/' || normalized === '/sign-in' || normalized === '/sign-up') return null
    if (PLAYER_ROUTE.test(normalized)) return deferredPlayerDetail
    return DEFERRED_ROUTE_SCREENS[normalized] ?? null
}

export function preloadDeferredScreenForPathname(pathname: string): Promise<void> {
    const screen = getDeferredScreenForPathname(pathname)
    if (!screen) return Promise.resolve()
    return screen.preload().then(() => undefined, () => undefined)
}

type IdleWindow = Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number
    cancelIdleCallback?: (handle: number) => void
}

const currentPathname = () => typeof window !== 'undefined' && typeof window.location?.pathname === 'string'
    ? window.location.pathname
    : null

const initialPathname = currentPathname()
if (initialPathname !== null) void preloadDeferredScreenForPathname(initialPathname)

export function preloadAuthenticatedScreens(priorityPathname?: string): () => void {
    const target = globalThis as unknown as IdleWindow
    const pathname = priorityPathname ?? currentPathname()
    const priority = pathname === null ? null : getDeferredScreenForPathname(pathname)
    const queue = priority ? AUTHENTICATED_SCREENS.filter(screen => screen !== priority) : AUTHENTICATED_SCREENS
    let cancelled = false
    let handle: number | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let index = 0

    const schedule = (callback: () => void) => {
        if (cancelled) return
        if (typeof target.requestIdleCallback === 'function') {
            handle = target.requestIdleCallback(callback, { timeout: 2000 })
        } else {
            timer = setTimeout(callback, 200)
        }
    }

    let stopResume: (() => void) | undefined
    const run = () => {
        if (cancelled || index >= queue.length) return
        if (!readsAllowed()) {
            stopResume = onLifecycle(['visible', 'online'], () => {
                if (!readsAllowed()) return
                stopResume?.()
                stopResume = undefined
                schedule(run)
            })
            return
        }
        const screen = queue[index]
        index += 1
        void screen.preload()
            .catch(() => undefined)
            .then(() => schedule(run))
    }

    if (priority) {
        void priority.preload()
            .catch(() => undefined)
            .then(() => schedule(run))
    } else {
        schedule(run)
    }

    return () => {
        cancelled = true
        stopResume?.()
        if (handle !== null && typeof target.cancelIdleCallback === 'function') target.cancelIdleCallback(handle)
        if (timer !== null) clearTimeout(timer)
    }
}
