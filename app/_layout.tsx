import { OfflineMutationNotice } from '@/components/OfflineMutationNotice'
import { DefaultTheme, ThemeProvider } from '@react-navigation/native'
import { useFonts } from 'expo-font'
import { Stack, useRouter, useSegments } from 'expo-router'
import { useEffect, useState } from 'react'
import { View } from 'react-native'

import { colors } from '@/constants/tokens'
import { criticalFonts } from '@/constants/fonts'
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

export const unstable_settings = {
    anchor: '(tabs)',
}

const NAV_THEME = {
    ...DefaultTheme,
    colors: {
        ...DefaultTheme.colors,
        background: colors.bgScreen,
        card: colors.bgCard,
        text: colors.textPrimary,
        border: colors.borderLight,
        primary: colors.primary,
    },
}

const STACK_STYLE = { flex: 1 } as const

export default function RootLayout() {
    useFonts(criticalFonts)

    return (
        <ThemeProvider value={NAV_THEME}>
            <FeedbackProvider>
                <AuthProvider>
                    <RootContent />
                </AuthProvider>
            </FeedbackProvider>
        </ThemeProvider>
    )
}

function RootContent() {
    const { session, loading } = useAuth()
    const [navigationMounted, setNavigationMounted] = useState(false)
    useBootShellHandoff()
    const router = useRouter()
    const segments = useSegments()
    const firstSegment = segments[0]
    const inAuthGroup = firstSegment === '(auth)' || firstSegment === 'sign-in' || firstSegment === 'sign-up'
    const route = inAuthGroup ? segments[segments.length - 1] : null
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

    const stack = (
        <Stack>
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="(auth)" options={{ headerShown: false }} />
            <Stack.Screen name="(modals)" options={{ headerShown: false }} />
            <Stack.Screen name="+not-found" options={{ headerShown: false }} />

            <Stack.Screen name="player/[id]" options={{ headerShown: false }} />
        </Stack>
    )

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
                        {stack}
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
