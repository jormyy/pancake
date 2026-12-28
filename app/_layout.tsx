import { OfflineMutationNotice } from '@/components/OfflineMutationNotice'
import { Outlet } from 'react-router'
import { usePathname, useRouter } from '@/lib/navigation'
import { useEffect, useState } from 'react'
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
    const { session, loading } = useAuth()
    const [navigationMounted, setNavigationMounted] = useState(false)
    useBootShellHandoff()
    const router = useRouter()
    const pathname = usePathname()
    const inAuthGroup = pathname === '/sign-in' || pathname === '/sign-up'
    const route = inAuthGroup ? pathname.slice(1) : null
    const authenticated = !!session && !inAuthGroup

    useEffect(() => { setNavigationMounted(true) }, [])

    useEffect(() => {
        if (loading || !navigationMounted) return
        if (session && inAuthGroup) {
            router.replace('/')
        } else if (!session && !inAuthGroup) {
            router.replace('/sign-in')
        }
    }, [session, loading, inAuthGroup, router, navigationMounted])

    return (
        <LeagueProvider>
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
                        <Outlet />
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
