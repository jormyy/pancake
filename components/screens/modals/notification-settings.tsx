import { useEffect, useRef } from 'react'

import { useAuth } from '@/hooks/use-auth'
import { useProfileResource } from '@/hooks/use-profile-resource'
import { NotificationSettings } from '@/components/settings/NotificationSettings'
import { WebPushSettings } from '@/components/WebPushSettings'
import { ErrorBanner, usePageMetrics } from '@/components/ui'
import { ModalScreen } from '@/components/ui/ModalScreen'
import { useGoBack } from '@/components/ui/useGoBack'
import { notificationPreferenceChanges, updateNotificationPreferences, type NotificationPreferences } from '@/lib/notification-preferences'
import { sessionGeneration } from '@/lib/session-cache-registry'
import { showAlert } from '@/lib/alert'
import { getErrorMessage } from '@/lib/shared/errors'
import { decide } from '@/lib/decision'
import { ScrollArea } from '@/components/ui/ScrollArea'
import styles from './notification-settings.module.css'

export default function NotificationSettingsScreen() {
    const { user } = useAuth()
    const back = useGoBack('/profile')
    const { padX } = usePageMetrics()
    const { preferences, profileLoaded, profileError, retryProfile } = useProfileResource(user?.id, 'preferences')
    const generation = sessionGeneration()
    const owner = `${user?.id ?? ''}:${generation}`
    const shown = useRef(preferences)
    shown.current = preferences
    const activeOwner = useRef<string | null>(owner)
    useEffect(() => {
        activeOwner.current = owner
        return () => { activeOwner.current = null }
    }, [owner])
    function change(update: (current: NotificationPreferences) => NotificationPreferences) {
        if (!user || !profileLoaded || activeOwner.current !== owner) return
        const next = update(shown.current)
        const changes = notificationPreferenceChanges(shown.current, next)
        const decision = decide('save your notification settings')
        const { admitted, completion } = updateNotificationPreferences(user.id, changes)
        // Two taps can share a render, but a refused device write must never enter the next edit.
        if (admitted) shown.current = next
        void completion.catch(error => {
            if (activeOwner.current !== owner || sessionGeneration() !== generation) { decision.fail(error); return }
            if (admitted) void retryProfile()
            const message = getErrorMessage(error)
            if (message === 'Unknown settings kind.') showAlert('Notification change not saved', 'Please try again in a few minutes.')
            else showAlert('Error', message)
        })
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
