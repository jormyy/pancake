import { useEffect, useRef } from 'react'

import { useAuth } from '@/hooks/use-auth'
import { useProfileResource } from '@/hooks/use-profile-resource'
import { NotificationSettings } from '@/components/settings/NotificationSettings'
import { WebPushSettings } from '@/components/WebPushSettings'
import { ErrorBanner, usePageMetrics } from '@/components/ui'
import { ModalScreen } from '@/components/ui/ModalScreen'
import { useGoBack } from '@/components/ui/useGoBack'
import { createNotificationPreferenceWriter, notificationPreferenceChanges, storeOfflineNotificationPreferences, updateNotificationPreferences, type NotificationPreferences } from '@/lib/notification-preferences'
import { isOnline } from '@/lib/lifecycle'
import { sessionGeneration } from '@/lib/session-cache-registry'
import { showAlert } from '@/lib/alert'
import { getErrorMessage } from '@/lib/shared/errors'
import { ScrollArea } from '@/components/ui/ScrollArea'
import styles from './notification-settings.module.css'

export default function NotificationSettingsScreen() {
    const { user } = useAuth()
    const back = useGoBack('/profile')
    const { padX } = usePageMetrics()
    const { preferences, profileLoaded, profileError, retryProfile, setPreferences } = useProfileResource(user?.id, 'preferences')
    const owner = `${user?.id ?? ''}:${sessionGeneration()}`
    const state = useRef({ owner, preferences, writer: createNotificationPreferenceWriter(
        (next, id) => user ? updateNotificationPreferences(user.id, next, id) : Promise.resolve(undefined),
    ) })
    if (state.current.owner !== owner) state.current = { owner, preferences, writer: createNotificationPreferenceWriter(
        (next, id) => user ? updateNotificationPreferences(user.id, next, id) : Promise.resolve(undefined),
    ) }
    state.current.preferences = preferences
    const activeOwner = useRef<string | null>(owner)
    activeOwner.current = owner
    useEffect(() => () => { activeOwner.current = null }, [])
    function change(update: (current: NotificationPreferences) => NotificationPreferences) {
        if (!user || !profileLoaded) return
        const session = state.current
        const previous = session.preferences
        const next = update(previous)
        const changes = notificationPreferenceChanges(previous, next)
        const online = isOnline()
        const { admitted, completion } = online
            ? { admitted: true, completion: session.writer.enqueue(changes, next) }
            : session.writer.enqueueOffline(changes, (patch, id) => storeOfflineNotificationPreferences(user.id, patch, id))
        const saved = completion.catch(error => {
            if (activeOwner.current !== session.owner) return undefined
            if (admitted && state.current.preferences === next) void retryProfile()
            const message = getErrorMessage(error)
            if (message === 'Unknown settings kind.') showAlert('Notification change not saved', 'Please try again in a few minutes.')
            else showAlert('Error', message)
            return undefined
        })
        // A denied device write must never become part of the next edit or its cached success.
        if (!admitted) return
        session.preferences = next
        setPreferences(next, { changes, saved, offline: !online })
    }
    return (
        <>
            <ModalScreen title="Notifications" onBack={back}>
                <ScrollArea contentClassName={styles.content} contentStyle={{ paddingInline: padX }} busy={!profileLoaded && !profileError}>
                    {profileError ? <ErrorBanner message={profileError} onRetry={retryProfile} /> : null}
                    {profileLoaded ? <NotificationSettings preferences={preferences} disabled={false} onChange={change} /> : null}
                    <WebPushSettings key={owner} />
                </ScrollArea>
            </ModalScreen>
        </>
    )
}
