import { useEffect } from 'react'
import { useGlobalSearchParams, useRouter, type Href } from '@/lib/navigation'
import { useAuth } from '@/hooks/use-auth'
import { useLeagueContext } from '@/contexts/league-context'
import { onLifecycle, readsAllowed } from '@/lib/lifecycle'

const NOTIFICATION_CLICK = 'PANCAKE_NOTIFICATION_CLICK'

// The service worker shows a push's details only when it names this account (public/sw.js).
function postPushOwner(userId: string | null) {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
    const message = { type: 'PANCAKE_PUSH_OWNER', userId }
    navigator.serviceWorker.controller?.postMessage(message)
    void navigator.serviceWorker.ready?.then(registration => registration.active?.postMessage(message)).catch(() => {})
}

export function useWebPushNotifications() {
    const { user } = useAuth()
    const userId = user?.id
    const router = useRouter()
    const { league } = useGlobalSearchParams<{ league?: string | string[] }>()
    const leagueParam = Array.isArray(league) ? league[0] : league
    const { memberships, current, setCurrent, membershipValidated } = useLeagueContext()

    // A notification link names its league. Switch to it, then drop the param so screens
    // that wait on it (the trades screen) resolve against the right league.
    useEffect(() => {
        if (!leagueParam) return
        const target = memberships.find(membership => membership.leagues.id === leagueParam)
        if (target && current?.id !== target.id) { setCurrent(target); return }
        if (target || membershipValidated) router.setParams({ league: undefined })
    }, [leagueParam, memberships, current?.id, setCurrent, membershipValidated, router])

    useEffect(() => {
        if (!userId || typeof window === 'undefined') return
        let stopped = false
        let running = false
        let queued = false
        let lastSuccess = 0
        const reconcile = (force = false) => {
            if (stopped || !readsAllowed()) return
            if (running) { queued ||= force; return }
            if (!force && Date.now() - lastSuccess < 300000) return
            running = true
            void import('@/lib/web-push').then(({ syncWebPushSubscription }) => syncWebPushSubscription())
                .then(() => { lastSuccess = Date.now() })
                .catch((error) => console.warn('Web push re-sync failed.', error))
                .finally(() => {
                    running = false
                    if (queued) { queued = false; reconcile(true) }
                })
        }
        const reconnect = () => reconcile(true)
        const onMessage = (event: MessageEvent) => {
            if (event.data?.type === 'PANCAKE_PUSH_SUBSCRIPTION_CHANGED') reconcile(true)
        }
        const stopLifecycle = onLifecycle(['focus', 'visible', 'online'], event => reconcile(event === 'online'))
        navigator.serviceWorker?.addEventListener('message', onMessage)
        navigator.serviceWorker?.addEventListener('controllerchange', reconnect)
        reconcile(true)
        return () => {
            stopped = true
            stopLifecycle()
            navigator.serviceWorker?.removeEventListener('message', onMessage)
            navigator.serviceWorker?.removeEventListener('controllerchange', reconnect)
        }
    }, [userId])

    useEffect(() => {
        if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
        const onMessage = (event: MessageEvent) => {
            if (event.data?.type === 'PANCAKE_NOTIFICATION_PROBE') {
                event.source?.postMessage({ type: 'PANCAKE_NOTIFICATION_READY', userId })
                return
            }
            if (event.data?.type !== NOTIFICATION_CLICK || typeof event.data.url !== 'string') return
            if (!event.data.url.startsWith('/') || event.data.url.startsWith('//')) return
            router.dismissTo(event.data.url as Href)
        }
        navigator.serviceWorker.addEventListener('message', onMessage)
        return () => navigator.serviceWorker.removeEventListener('message', onMessage)
    }, [router, userId])

    // The worker can deliver a pending tap as soon as it learns the owner.
    useEffect(() => {
        if (!userId) return
        postPushOwner(userId)
        return () => postPushOwner(null)
    }, [userId])
}
