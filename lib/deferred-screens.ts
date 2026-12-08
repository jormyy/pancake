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

const AUTHENTICATED_SCREENS = [
    deferredLeague,
    deferredRoster,
    deferredTrades,
    deferredPlayers,
    deferredProfile,
    deferredDraft,
    deferredMatchup,
    deferredTeamRoster,
    deferredClaimPlayer,
    deferredLineup,
    deferredProposeTrade,
    deferredCommissionerSettings,
    deferredDraftRoom,
    deferredRookieDraftRoom,
    deferredPlayerDetail,
    deferredTimeline,
    deferredCreateLeague,
    deferredJoinLeague,
    deferredChangePassword,
]

type IdleWindow = Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number
    cancelIdleCallback?: (handle: number) => void
}

export function preloadAuthenticatedScreens(): () => void {
    const target = globalThis as unknown as IdleWindow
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

    const run = () => {
        if (cancelled) return
        const screen = AUTHENTICATED_SCREENS[index]
        index += 1
        if (!screen) return
        void screen.preload()
            .catch(() => undefined)
            .then(() => schedule(run))
    }

    schedule(run)

    return () => {
        cancelled = true
        if (handle !== null && typeof target.cancelIdleCallback === 'function') target.cancelIdleCallback(handle)
        if (timer !== null) clearTimeout(timer)
    }
}
