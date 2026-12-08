import { useEffect, useRef, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Button } from '@/components/ui'
import { spacing, textStyles, controlSize } from '@/constants/tokens'
import { showAlert } from '@/lib/alert'
import { useBrowserReadActivity } from '@/hooks/use-browser-read-activity'
import { sessionGeneration } from '@/lib/session-cache-registry'
import { getErrorMessage } from '@/lib/shared/errors'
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
    const lifetime = useRef(0)
    const action = useRef(0)
    const { active, revision, isCurrent } = useBrowserReadActivity()

    useEffect(() => {
        if (!active) return
        const mounted = ++lifetime.current
        const generation = sessionGeneration()
        const startedAt = action.current
        const current = () => lifetime.current === mounted && sessionGeneration() === generation
            && isCurrent(revision) && action.current === startedAt
        getWebPushStatus()
            .then((next) => { if (current()) setStatus(next) })
            .catch(() => { if (current()) setStatus('unavailable') })
        return () => { lifetime.current += 1 }
    }, [active, revision, isCurrent])

    useEffect(() => {
        if (status) onStatusChange?.(status)
    }, [status, onStatusChange])

    function captureAction() {
        const mounted = lifetime.current
        const generation = sessionGeneration()
        return () => lifetime.current === mounted && sessionGeneration() === generation
    }

    function applyFailure(failure: unknown) {
        setStatus('off')
        setError(getErrorMessage(failure))
    }

    function handleEnable() {
        const current = captureAction()

        action.current += 1
        setBusy(true)
        setError(null)
        enableWebPush()
            .then((next) => { if (current()) setStatus(next) })
            .catch((failure) => { if (current()) applyFailure(failure) })
            .finally(() => { if (current()) setBusy(false) })
    }

    async function handleDisable() {
        const current = captureAction()
        action.current += 1
        setBusy(true)
        try {
            await disableWebPush()
            if (current()) setStatus('off')
        } catch (failure) {
            if (current()) showAlert('Error', getErrorMessage(failure))
        } finally {
            if (current()) setBusy(false)
        }
    }

    async function handleTest() {
        const current = captureAction()
        action.current += 1
        setBusy(true)
        try {
            const result = await sendTestWebPush()
            if (current() && result.sent === 0) {
                showAlert('No notification sent', 'This device is not registered anymore. Turn notifications off and on again.')
                const next = await getWebPushStatus()
                if (current()) setStatus(next)
            }
        } catch (failure) {
            if (current()) showAlert('Error', getErrorMessage(failure))
        } finally {
            if (current()) setBusy(false)
        }
    }

    if (!status) {
        return (
            <View style={styles.row} aria-busy accessibilityState={{ busy: true }}>
                <Text style={styles.label}>This device</Text>
                <View style={{ minHeight: controlSize.minTouch, minWidth: 80 }} />
            </View>
        )
    }

    const copy = error
        ? `Notifications were not turned on. ${error}`
        : status === 'denied' ? webPushDeniedHint() : STATUS_COPY[status]
    const canEnable = status === 'off' || status === 'dismissed'
    return (
        <View style={styles.row}>
            <View style={styles.text}>
                <Text style={styles.label}>This device</Text>
                <Text style={styles.detail}>
                    {copy ?? (status === 'on' ? 'Push notifications are on.' : 'Get alerts for trades, waivers, and drafts.')}
                </Text>
            </View>
            {canEnable ? (
                <Button title={error ? 'Retry' : 'Turn on'} size="sm" icon="notifications-active" loading={busy} onPress={handleEnable} />
            ) : null}
            {status === 'on' ? (
                <View style={styles.actions}>
                    <Button title="Test" size="sm" variant="outline" disabled={busy} onPress={handleTest} />
                    <Button title="Turn off" size="sm" variant="ghost" disabled={busy} onPress={handleDisable} />
                </View>
            ) : null}
        </View>
    )
}

const styles = StyleSheet.create({
    row: {
        minHeight: 60,
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.sm,
        gap: spacing.md,
    },
    text: { flex: 1, minWidth: 180, gap: spacing.xxs },
    label: { ...textStyles.rowTitle },
    detail: { ...textStyles.meta },
    actions: { flexDirection: 'row', gap: spacing.sm },
})
