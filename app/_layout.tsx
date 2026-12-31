import { OfflineMutationNotice } from '@/components/OfflineMutationNotice'
import { Outlet, useLocation, useNavigate } from 'react-router'
import { interruptedTrade, tradeVisitKey } from '@/lib/trade-composer-draft'
import { useEffect, useMemo, useState } from 'react'
import styles from './_layout.module.css'

import { AuthProvider, useAuth } from '@/hooks/use-auth'
import { LeagueProvider } from '@/contexts/league-context'
import { useWebPushNotifications } from '@/hooks/use-web-push-notifications'
import { FeedbackProvider } from '@/components/ui/feedback'
import { WebAppShell } from '@/components/navigation/WebTabShell'
import { LeagueAccessNotice } from '@/components/LeagueAccessNotice'
import { PerfBeacon } from '@/hooks/use-perf-beacon'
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

function RootContent() {
    const { session, loading, restorationStatus } = useAuth()
    const [navigationMounted, setNavigationMounted] = useState(false)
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
        if (loading || !navigationMounted) return
        if (session && inAuthGroup) {
            if (trade) {
                void navigate({ pathname: '/propose-trade', search: trade.search }, { replace: true, state: { tradeVisitKey: trade.key } })
            } else void navigate('/', { replace: true })
        } else if (!session && !inAuthGroup) {
            const state = pathname === '/propose-trade' && restorationStatus === 'expired'
                ? { interruptedTrade: { key: tradeVisitKey(location), search: location.search } } : null
            void navigate('/sign-in', { replace: true, state })
        }
    }, [session, loading, restorationStatus, inAuthGroup, location, pathname, navigate, navigationMounted, trade])

    return (
        <LeagueProvider returningMemberId={trade?.memberId}>
            {/* Retire private dialogs and their update holds on account changes without remounting the shell. */}
            <FeedbackProvider key={session?.user.id}>{null}</FeedbackProvider>
            {authenticated ? <AuthenticatedRuntime /> : null}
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

function AuthenticatedRuntime() {
    useWebPushNotifications()
    useEffect(() => preloadAuthenticatedScreens(typeof window !== 'undefined' && typeof window.location?.pathname === 'string'
        ? window.location.pathname
        : undefined), [])
    return <PerfBeacon />
}
