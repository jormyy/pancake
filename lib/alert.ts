import { holdPwaUpdate } from '@/lib/pwa-update-guard'
import { Alert, Platform } from 'react-native'
import { feedbackBridge } from '@/components/ui/feedback'

type BrowserAlertWindow = Window & { __pancakeAlerts?: string[] }

function captureBrowserAlert(title: string, message?: string) {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return
    const alerts = (window as BrowserAlertWindow).__pancakeAlerts
    if (Array.isArray(alerts)) alerts.push(message ? `${title}\n\n${message}` : title)
}

export function showAlert(title: string, message?: string, variant: 'info' | 'success' | 'error' = 'error') {
    const api = feedbackBridge.api
    if (api) {
        captureBrowserAlert(title, message)
        api.toast({ title, message: message ?? title, variant })
        return
    }
    if (Platform.OS === 'web') {
        window.alert(message ? `${title}\n\n${message}` : title)
    } else {
        Alert.alert(title, message)
    }
}

export function showSuccess(title: string, message?: string) {
    showAlert(title, message, 'success')
}

export function confirmAction(
    title: string,
    message: string,
    onConfirm: () => void,
    confirmText = 'Confirm',
    destructive = true,
) {
    const releaseUpdate = holdPwaUpdate('confirmation')
    const api = feedbackBridge.api
    if (api) {
        void api.confirm({ title, message, confirmText, destructive }).then((ok) => {
            if (ok) return onConfirm()
        }).finally(releaseUpdate)
        return
    }
    if (Platform.OS === 'web') {
        try {
            if (window.confirm(`${title}\n\n${message}`)) onConfirm()
        } finally { releaseUpdate() }
    } else {
        Alert.alert(title, message, [
            { text: 'Cancel', style: 'cancel', onPress: releaseUpdate },
            { text: confirmText, style: destructive ? 'destructive' : 'default', onPress: () => { try { onConfirm() } finally { releaseUpdate() } } },
        ], { onDismiss: releaseUpdate })
    }
}
