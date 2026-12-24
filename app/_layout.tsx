import { OfflineMutationNotice } from '@/components/OfflineMutationNotice'
import { Outlet } from 'react-router'
import { usePathname, useRouter } from '@/lib/navigation'
import { useEffect, useState } from 'react'
import { View } from 'react-native'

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

const STACK_STYLE = { flex: 1 } as const

export default function RootLayout() {
    return (
        <FeedbackProvider>
            <AuthProvider>
                <RootContent />
            </AuthProvider>
        </FeedbackProvider>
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
            {authenticated ? <AuthenticatedRuntime /> : null}
            <WebAppShell chrome={authenticated}>
                <AuthHydrationFrame route={route}>
                    <View style={STACK_STYLE}>
                        {authenticated ? (
                            <>
                                <LeagueAccessNotice />
                                <OfflineMutationNotice />
                            </>
                        ) : null}
                        <Outlet />
                    </View>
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
