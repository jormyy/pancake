import { useEffect, useEffectEvent, useState } from 'react'
import { Button } from '@/components/ui'
import styles from './WebPushSettings.module.css'
import { showAlert } from '@/lib/alert'
import { useBrowserReadActivity } from '@/hooks/use-browser-read-activity'
import { useScope } from '@/hooks/use-scope'
import { getErrorMessage } from '@/lib/shared/errors'
import { decide } from '@/lib/decision'
import {
    disableWebPush,
    enableWebPush,
    getWebPushStatus,
    sendTestWebPush,
    webPushDeniedHint,
    type WebPushStatus,
} from '@/lib/web-push'

const STATUS_COPY: Partial<Record<WebPushStatus, string>> = {
    'needs-install': 'To get notifications on iPhone, tap Share → Add to Home Screen, then open Pancake from your Home Screen.',
    unsupported: "This browser can't show notifications. Try Chrome, Edge, or Safari, or add Pancake to your Home Screen on iPhone.",
    unavailable: "Notifications aren't available right now. Try again in a moment.",
    dismissed: 'Notifications were not turned on. Tap Turn on to try again.',
}

export function WebPushSettings({ onStatusChange }: { onStatusChange?: (status: WebPushStatus) => void }) {
    const [status, setStatus] = useState<WebPushStatus | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const scope = useScope('web-push-settings')
    const { active, revision, isCurrent } = useBrowserReadActivity()
    const actionPending = useEffectEvent(() => busy)

    useEffect(() => {
        // Visibility changes retire reads, not a permission prompt or device action.
        if (!active || actionPending()) return
        const read = scope.latest(() => isCurrent(revision))
        getWebPushStatus()
            .then(next => read.commit(() => setStatus(next)))
            .catch(() => read.commit(() => setStatus('unavailable')))
    }, [active, revision, isCurrent, scope])

    useEffect(() => {
        if (status) onStatusChange?.(status)
    }, [status, onStatusChange])

    async function handleEnable() {
        const action = scope.latest()
        const decision = decide('turn on notifications')
        setBusy(true)
        setError(null)
        try {
            const next = await enableWebPush()
            action.commit(() => setStatus(next))
        } catch (failure) {
            const shown = action.commit(() => {
                setStatus('off')
                setError(getErrorMessage(failure))
            })
            if (!shown) decision.fail(failure)
        } finally {
            action.commit(() => setBusy(false))
        }
    }

    async function handleDisable() {
        const action = scope.latest()
        const decision = decide('turn off notifications')
        setBusy(true)
        try {
            await disableWebPush()
            action.commit(() => setStatus('off'))
        } catch (failure) {
            decision.fail(failure, action.live())
        } finally {
            action.commit(() => setBusy(false))
        }
    }

    async function handleTest() {
        const action = scope.latest()
        setBusy(true)
        try {
            const result = await sendTestWebPush()
            if (action.live() && result.sent === 0) {
                const next = await getWebPushStatus()
                action.commit(() => {
                    setStatus(next)
                    showAlert('No notification sent', result.failed === 0 && next === 'off'
                        ? 'This device is not registered. Turn notifications on again.'
                        : 'Try again in a moment.')
                })
            }
        } catch (failure) {
            action.commit(() => showAlert('Error', getErrorMessage(failure)))
        } finally {
            action.commit(() => setBusy(false))
        }
    }

    if (!status) {
        return (
            <div className={styles.row} aria-busy>
                <span className={styles.label}>This device</span>
                <div className={styles.placeholder} />
            </div>
        )
    }

    const copy = error
        ? `Notifications were not turned on. ${error}`
        : status === 'denied' ? webPushDeniedHint() : STATUS_COPY[status]
    const canEnable = status === 'off' || status === 'dismissed'
    return (
        <div className={styles.row}>
            <div className={styles.text}>
                <span className={styles.label}>This device</span>
                <span className={styles.detail}>
                    {copy ?? (status === 'on' ? 'Push notifications are on.' : 'Get alerts for trades, waivers, and drafts.')}
                </span>
            </div>
            {canEnable ? (
                <Button title={error ? 'Retry' : 'Turn on'} size="sm" icon="notifications-active" loading={busy} onClick={handleEnable} />
            ) : null}
            {status === 'on' ? (
                <div className={styles.actions}>
                    <Button title="Test" size="sm" variant="outline" disabled={busy} onClick={handleTest} />
                    <Button title="Turn off" size="sm" variant="ghost" disabled={busy} onClick={handleDisable} />
                </div>
            ) : null}
        </div>
    )
}
