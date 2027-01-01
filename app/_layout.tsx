import { OfflineMutationNotice } from '@/components/OfflineMutationNotice'
import { createPath, Outlet, useLocation, useNavigate } from 'react-router'
import { interruptedTrade, tradeVisitKey } from '@/lib/trade-composer-draft'
import { useEffect, useMemo, useRef, useState } from 'react'
import { STATIC_DOCUMENTS } from '@/web/static-documents'
import styles from './_layout.module.css'

import { AuthProvider, useAuth } from '@/hooks/use-auth'
import { LeagueProvider, useLeagueContext } from '@/contexts/league-context'
import { useWebPushNotifications } from '@/hooks/use-web-push-notifications'
import { FeedbackProvider, feedbackBridge } from '@/components/ui/feedback'
import { WebAppShell } from '@/components/navigation/WebTabShell'
import { LeagueAccessNotice } from '@/components/LeagueAccessNotice'
import { PerfBeacon } from '@/hooks/use-perf-beacon'
import { PlayerPreparation } from '@/components/navigation/PlayerPreparation'
import { AuthHydrationFrame } from '@/components/auth/AuthHydrationFrame'
import { useBootShellHandoff } from '@/hooks/use-boot-shell-handoff'
import { preloadAuthenticatedScreens } from '@/lib/deferred-screens'

export { RouteErrorBoundary as ErrorBoundary } from '@/components/navigation/RouteErrorBoundary'

export default function RootLayout() {
    return (
        <AuthProvider>
            <RootContent />
        </AuthProvider>
    )
}

const TAB_HELD_ACCOUNT = 'pancake:tab-held-account'

/** A tab whose storage cannot be read counts as used: its history may hold someone else's pages. */
function tabHeldAccount() {
    try { return sessionStorage.getItem(TAB_HELD_ACCOUNT) !== null } catch { return true }
}

function openedFromHistory() {
    return (performance.getEntriesByType('navigation') as PerformanceNavigationTiming[])[0]?.type === 'back_forward'
}

function resumableAddress(address: unknown) {
    if (typeof address !== 'string') return null
    const [path] = address.split(/[?#]/, 1)
    if (path === '/sign-in' || path === '/sign-up' || path === '/+not-found' || path === '/player/[id]') return null
    return STATIC_DOCUMENTS.some(page => page.pathname === path) || /^\/player\/[\w-]+$/.test(path) ? address : null
}

function RootContent() {
    const { session, loading, restorationStatus } = useAuth()
    const [navigationMounted, setNavigationMounted] = useState(false)
    const firstVisit = useRef(true)
    useBootShellHandoff()
    const navigate = useNavigate()
    const location = useLocation()
    const { pathname } = location
    const inAuthGroup = pathname === '/sign-in' || pathname === '/sign-up'
    const route = inAuthGroup ? pathname.slice(1) : null
    const authenticated = !!session && !inAuthGroup
    const trade = useMemo(() => session && location.pathname === '/sign-in'
        ? interruptedTrade(location.state, session.user.id) : null, [session, location])

    useEffect(() => { setNavigationMounted(true) }, [])

    useEffect(() => {
        // A new session marks the tab only once it has left the form, which must still find the link that opened it.
        if (session ? inAuthGroup : restorationStatus === 'missing') return
        // Full storage loses the mark; openedFromHistory still refuses this tab's earlier pages.
        try { sessionStorage.setItem(TAB_HELD_ACCOUNT, '1') } catch {}
    }, [session, inAuthGroup, restorationStatus])

    useEffect(() => {
        if (loading || !navigationMounted) return
        // Only a fresh signed-out link is kept for sign-in, never a page the last person left open or in this tab's history.
        const incoming = firstVisit.current && restorationStatus === 'missing' && !openedFromHistory()
        firstVisit.current = false
        if (session && inAuthGroup) {
            if (trade) {
                void navigate({ pathname: '/propose-trade', search: trade.search }, { replace: true, state: { tradeVisitKey: trade.key } })
            } else {
                const requestedPath = pathname === '/sign-in' && !tabHeldAccount() ? resumableAddress(location.state?.requestedPath) : null
                void navigate(requestedPath ?? '/', { replace: true })
            }
        } else if (!session && !inAuthGroup) {
            const requestedPath = incoming ? resumableAddress(createPath(location)) : null
            const state = pathname === '/propose-trade' && restorationStatus === 'expired'
                ? { interruptedTrade: { key: tradeVisitKey(location), search: location.search } }
                : requestedPath ? { requestedPath } : null
            void navigate('/sign-in', { replace: true, state })
        }
    }, [session, loading, restorationStatus, inAuthGroup, location, pathname, navigate, navigationMounted, trade])

    return (
        <LeagueProvider returningMemberId={trade?.memberId}>
            {/* Retire private dialogs and their update holds on account changes without remounting the shell. */}
            <FeedbackProvider key={session?.user.id}>{null}</FeedbackProvider>
            {authenticated ? <AuthenticatedRuntime /> : null}
            <ForgetMessagesAcrossLeagues />
            <WebAppShell chrome={authenticated}>
                <AuthHydrationFrame route={route}>
                    <div className={styles.stack}>
                        {authenticated ? (
                            <>
                                <LeagueAccessNotice />
                                <OfflineMutationNotice />
                            </>
                        ) : null}
                        {/* A direct account replacement stays on the same route; retire the previous owner's local selections. */}
                        <Outlet key={pathname === '/propose-trade' ? session?.user.id : undefined} />
                    </div>
                </AuthHydrationFrame>
            </WebAppShell>
        </LeagueProvider>
    )
}

// A message about one league says nothing true in another.
function ForgetMessagesAcrossLeagues() {
    const leagueId = useLeagueContext().currentLeague?.id
    const last = useRef(leagueId)
    useEffect(() => {
        if (!leagueId) return
        if (last.current && last.current !== leagueId) feedbackBridge.api?.clear()
        last.current = leagueId
    }, [leagueId])
    return null
}

function AuthenticatedRuntime() {
    useWebPushNotifications()
    useEffect(() => preloadAuthenticatedScreens(typeof window !== 'undefined' && typeof window.location?.pathname === 'string'
        ? window.location.pathname
        : undefined), [])
    return <><PerfBeacon /><PlayerPreparation /></>
}
