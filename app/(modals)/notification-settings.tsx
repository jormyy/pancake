import { useEffect, useRef } from 'react'

import { useAuth } from '@/hooks/use-auth'
import { useProfileResource } from '@/hooks/use-profile-resource'
import { NotificationSettings } from '@/components/settings/NotificationSettings'
import { WebPushSettings } from '@/components/WebPushSettings'
import { ErrorBanner, usePageMetrics } from '@/components/ui'
import { ModalScreen } from '@/components/ui/ModalScreen'
import { useGoBack } from '@/components/ui/useGoBack'
import { createNotificationPreferenceWriter, notificationPreferenceChanges, updateNotificationPreferences, type NotificationPreferences } from '@/lib/notification-preferences'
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
        next => user ? updateNotificationPreferences(user.id, next) : Promise.resolve(),
    ) })
    if (state.current.owner !== owner) state.current = { owner, preferences, writer: createNotificationPreferenceWriter(
        next => user ? updateNotificationPreferences(user.id, next) : Promise.resolve(),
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
        session.preferences = next
        const saved = session.writer.enqueue(notificationPreferenceChanges(previous, next), next).then(() => true, error => {
            if (activeOwner.current !== session.owner) return false
            if (state.current.preferences === next) void retryProfile()
            const message = getErrorMessage(error)
            if (message === 'Unknown settings kind.') showAlert('Notification change not saved', 'Please try again in a few minutes.')
            else showAlert('Error', message)
            return false
        })
        setPreferences(next, saved)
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
