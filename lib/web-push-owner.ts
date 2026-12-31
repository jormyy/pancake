// The worker can show private details before the app has a signed-in screen.
export function postPushOwner(userId: string | null) {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
    const message = { type: 'PANCAKE_PUSH_OWNER', userId }
    const unavailable = () => console.warn('Could not update the notification owner.')
    try {
        const worker = navigator.serviceWorker
        void worker.ready?.then(registration => registration.active?.postMessage(message)).catch(unavailable)
        worker.controller?.postMessage(message)
    } catch {
        unavailable()
    }
}
