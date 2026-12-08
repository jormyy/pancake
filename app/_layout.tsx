import { OfflineMutationNotice } from '@/components/OfflineMutationNotice'
import { DefaultTheme, ThemeProvider } from '@react-navigation/native'
import { useFonts } from 'expo-font'
import { Stack, useRouter, useSegments } from 'expo-router'
import { useEffect, useState, type PropsWithChildren } from 'react'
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

    if (inAuthGroup) {
        return (
            <AuthHydrationFrame route={route}>
                <View style={STACK_STYLE}>{stack}</View>
            </AuthHydrationFrame>
        )
    }

    if (!authenticated) {
        return (
            <LeagueProvider>
                <View style={STACK_STYLE}>{stack}</View>
            </LeagueProvider>
        )
    }

    return <AuthenticatedShell route={route}>{stack}</AuthenticatedShell>
}

function AuthenticatedShell({ route, children }: PropsWithChildren<{ route: string | null }>) {
    useWebPushNotifications()

    return (
        <LeagueProvider>
            <PerfBeacon />
            <WebAppShell chrome>
                <AuthHydrationFrame route={route}>
                    <View style={STACK_STYLE}>
                        <LeagueAccessNotice />
                        <OfflineMutationNotice />
                        {children}
                    </View>
                </AuthHydrationFrame>
            </WebAppShell>
        </LeagueProvider>
    )
}
