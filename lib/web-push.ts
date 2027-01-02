import { apiPost, apiReadPost } from '@/lib/shared/api'
import { errorCode, errorStatus, getErrorMessage } from '@/lib/shared/errors'
import { sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import {
    admitWebPushIntent, assertWebPushIntent, captureWebPushIntent, clearWebPushRetiring, closeWebPushIntent,
    markWebPushRetiring, readWebPushAuthority, retireWebPushEndpoint, saveWebPushAuthority,
    type WebPushAuthority, type WebPushIntent,
} from '@/lib/web-push-state'

export type WebPushStatus =
    | 'unsupported'
    | 'needs-install'
    | 'unavailable'
    | 'off'
    | 'dismissed'
    | 'denied'
    | 'on'

let publicKeyRequest: Promise<string | null> | null = null
const WORKER_READY_TIMEOUT_MS = 15000

export function webPushDeniedHint(): string {
    return isIos()
        ? 'Notifications are off for Pancake. Open Settings > Notifications > Pancake, allow notifications, then reopen the app.'
        : 'Notifications are blocked. Allow them for this site in your browser settings, then reload Pancake.'
}

function isIos(): boolean {
    if (typeof navigator === 'undefined') return false

    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

function isStandalone(): boolean {
    if (typeof window === 'undefined') return false
    return window.matchMedia?.('(display-mode: standalone)').matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone === true
}

function hasPushApi(): boolean {
    return typeof window !== 'undefined' &&
        typeof navigator !== 'undefined' &&
        'serviceWorker' in navigator &&
        'PushManager' in window &&
        'Notification' in window
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(normalized + '='.repeat((4 - (normalized.length % 4)) % 4))
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
}

function sameKey(subscription: PushSubscription, publicKey: string): boolean {
    const current = subscription.options?.applicationServerKey
    if (!current) return true
    const expected = base64UrlToBytes(publicKey)
    const actual = new Uint8Array(current)
    return actual.length === expected.length && actual.every((byte, index) => byte === expected[index])
}

export function getWebPushPublicKey(): Promise<string | null> {
    publicKeyRequest ??= apiReadPost<{ publicKey: string | null }>('/profile/web-push/config', {})
        .then((result) => result.publicKey)
        .catch((error) => {
            publicKeyRequest = null
            throw error
        })
    return publicKeyRequest
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null
    let registered = await navigator.serviceWorker.getRegistration()
    if (!registered) {
        try { registered = await navigator.serviceWorker.register('/sw.js') } catch { return null }
    }
    if (!registered) return null
    const ready = navigator.serviceWorker.ready
    if (!ready || typeof ready.then !== 'function') return registered
    let timer: ReturnType<typeof setTimeout> | undefined
    const active = await Promise.race([
        ready.then((worker) => worker as ServiceWorkerRegistration | null).catch(() => null),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), WORKER_READY_TIMEOUT_MS) }),
    ])
    if (timer !== undefined) clearTimeout(timer)
    return active ?? registered
}

let operationGeneration = 0

type Identity = { ownerId: string; generation: number; operation: number }
type Operation = Identity & { intent: WebPushIntent; receipt?: RegistrationConfirmation }
type RegistrationReceipt = { applied: boolean; generation?: number; revocationCredential?: string }
type RegistrationConfirmation = { ownerId: string; endpoint: string; p256dh: string; auth: string }
type ServerRegistration = { registered: boolean; missing: boolean }

function identity(): Identity {
    const ownerId = sessionOwner()
    if (!ownerId) throw new Error('Sign in to manage notifications.')
    return { ownerId, generation: sessionGeneration(), operation: operationGeneration }
}

function assertIdentity(captured: Identity): void {
    if (captured.ownerId !== sessionOwner() || captured.generation !== sessionGeneration()
        || captured.operation !== operationGeneration) throw new Error('Your notification action changed. Please retry.')
}

async function assertOperation(operation: Operation): Promise<void> {
    assertIdentity(operation)
    await assertWebPushIntent(operation.intent)
    assertIdentity(operation)
}

async function remember(endpoint: string, receipt: RegistrationReceipt, ownerId: string | null, subscriptionKeys?: { p256dh: string; auth: string }): Promise<void> {
    if (!receipt.applied) return
    if (typeof receipt.generation !== 'number' || typeof receipt.revocationCredential !== 'string') {
        throw new Error('Notification registration acknowledgement is missing.')
    }
    await saveWebPushAuthority(endpoint, { generation: receipt.generation, revocationCredential: receipt.revocationCredential, ownerId, subscriptionKeys, savedAt: Date.now() })
}

function confirmedAuthority(stored: WebPushAuthority | null, ownerId: string, keys: { p256dh: string; auth: string }): boolean {
    return Boolean(stored && stored.ownerId === ownerId && stored.generation > 0
        && stored.subscriptionKeys?.p256dh === keys.p256dh
        && stored.subscriptionKeys.auth === keys.auth
        && typeof stored.savedAt === 'number' && stored.savedAt <= Date.now()
        && Date.now() - stored.savedAt < 7 * 24 * 60 * 60 * 1000)
}

async function saveSubscription(subscription: PushSubscription, operation: Operation, force = false): Promise<void> {
    await assertOperation(operation)
    const json = subscription.toJSON()
    const subscriptionKeys = { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' }
    const stored = await readWebPushAuthority(subscription.endpoint, operation.intent)
    await assertOperation(operation)
    if (!force && confirmedAuthority(stored, operation.ownerId, subscriptionKeys)) return
    const authority = await readWebPushAuthority(subscription.endpoint, operation.intent, true)
    if (!authority) throw new Error('Your notification action changed. Please retry.')
    const receipt = await apiPost<RegistrationReceipt>('/profile/web-push/subscribe', {
        endpoint: subscription.endpoint,
        ...subscriptionKeys,
        generation: authority.generation,
        revocationCredential: authority.revocationCredential,
    }, { expectedUserId: operation.ownerId, beforeSend: () => assertOperation(operation) })
    if (!receipt.applied) throw new Error('Notification registration was not confirmed.')
    await remember(subscription.endpoint, receipt, operation.ownerId, subscriptionKeys)
    operation.receipt = { ownerId: operation.ownerId, endpoint: subscription.endpoint, ...subscriptionKeys }
    await assertOperation(operation)
}

async function replaceSubscription(worker: ServiceWorkerRegistration, previous: PushSubscription | null, publicKey: string, operation: Operation): Promise<PushSubscription> {
    await assertOperation(operation)
    if (previous && !await previous.unsubscribe()) throw new Error('Could not reset notifications. Please retry.')
    await assertOperation(operation)
    const next = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) })
    await assertOperation(operation)
    if (next.endpoint === previous?.endpoint || next.endpoint === operation.intent.retiredEndpoint
        || next.endpoint === operation.intent.retiringEndpoint) throw new Error('The browser kept the old notification registration. Please retry.')
    return next
}

async function reconcileSubscription(worker: ServiceWorkerRegistration, subscription: PushSubscription, publicKey: string, operation: Operation, force = false): Promise<PushSubscription> {
    try { await saveSubscription(subscription, operation, force); return subscription }
    catch (error) {
        if (errorCode(error) !== 'WEB_PUSH_STALE') throw error
        const next = await replaceSubscription(worker, subscription, publicKey, operation)
        await saveSubscription(next, operation)
        return next
    }
}

function sameSubscription(left: PushSubscription, right: PushSubscription): boolean {
    if (left.endpoint !== right.endpoint) return false
    const keys = left.toJSON().keys
    const expected = right.toJSON().keys
    return keys?.p256dh === expected?.p256dh && keys?.auth === expected?.auth
}

async function serverRegistered(subscription: PushSubscription, operation: Operation): Promise<ServerRegistration> {
    const keys = subscription.toJSON().keys
    let result: { registered?: boolean }
    try {
        result = await apiReadPost<{ registered?: boolean }>('/profile/web-push/status',
            { endpoint: subscription.endpoint, p256dh: keys?.p256dh ?? '', auth: keys?.auth ?? '' },
            { expectedUserId: operation.ownerId, beforeSend: () => assertOperation(operation) })
    } catch (error) {
        if (!missingStatusRoute(error)) throw error
        await assertOperation(operation)
        return { registered: false, missing: true }
    }
    await assertOperation(operation)
    return { registered: result.registered === true, missing: false }
}

function missingStatusRoute(error: unknown): boolean {
    return errorStatus(error) === 404 && errorCode(error) === undefined && getErrorMessage(error) === 'Not found'
}

function receiptConfirmed(subscription: PushSubscription, operation: Operation): boolean {
    const keys = subscription.toJSON().keys
    const receipt = operation.receipt
    return Boolean(receipt && receipt.ownerId === operation.ownerId && receipt.endpoint === subscription.endpoint
        && receipt.p256dh === (keys?.p256dh ?? '') && receipt.auth === (keys?.auth ?? ''))
}

async function confirmRegistration(worker: ServiceWorkerRegistration, subscription: PushSubscription, publicKey: string, operation: Operation): Promise<boolean> {
    await assertOperation(operation)
    const current = await worker.pushManager.getSubscription()
    await assertOperation(operation)
    if (!current || !sameSubscription(current, subscription) || !sameKey(current, publicKey)) return false
    const status = await serverRegistered(current, operation)
    await assertOperation(operation)
    const registered = status.registered || (status.missing && receiptConfirmed(current, operation))
    await assertOperation(operation)
    const latest = await worker.pushManager.getSubscription()
    await assertOperation(operation)
    return registered && Boolean(latest && sameSubscription(latest, current) && sameKey(latest, publicKey))
}

export async function getWebPushStatus(): Promise<WebPushStatus> {
    if (!hasPushApi()) return isIos() && !isStandalone() ? 'needs-install' : 'unsupported'
    if (isIos() && !isStandalone()) return 'needs-install'
    try {
        if (Notification.permission === 'denied') return 'denied'
        const captured = identity()
        const intent = await captureWebPushIntent()
        if (intent.ownerId !== captured.ownerId) return 'off'
        const worker = await registration()
        if (!worker) return 'unsupported'
        if (intent.retiringEndpoint && await retryPendingRetirement(worker, intent)) return 'off'
        if (!intent.allowed || intent.ownerId !== captured.ownerId) return 'off'
        const publicKey = await getWebPushPublicKey().catch(() => null)
        if (!publicKey) return 'unavailable'
        const operation = { ...captured, intent }
        await assertOperation(operation)
        if (Notification.permission !== 'granted') return 'off'
        const subscription = await worker.pushManager.getSubscription()
        await assertOperation(operation)
        if (subscription && subscription.endpoint !== intent.retiredEndpoint && sameKey(subscription, publicKey)
            && await confirmRegistration(worker, subscription, publicKey, operation)) return 'on'
        if (!intent.pushEnabled) return 'off'
        let next: PushSubscription
        if (!subscription || subscription.endpoint === intent.retiredEndpoint || !sameKey(subscription, publicKey)) {
            next = await replaceSubscription(worker, subscription, publicKey, operation)
            await reconcileSubscription(worker, next, publicKey, operation)
        } else {
            next = await reconcileSubscription(worker, subscription, publicKey, operation, true)
        }
        return await confirmRegistration(worker, next, publicKey, operation) ? 'on' : 'off'
    } catch { return 'off' }
}

export async function enableWebPush(): Promise<WebPushStatus> {
    if (!hasPushApi()) return getWebPushStatus()
    const captured = identity()
    const previous = captureWebPushIntent()
    const requestedPermission = Notification.requestPermission()
    const prior = await previous
    const permission = await requestedPermission
    assertIdentity(captured)
    if (permission === 'denied') return 'denied'
    if (permission !== 'granted') return 'dismissed'
    const intent = await admitWebPushIntent(prior, captured.ownerId, 'enable')
    if (!intent?.allowed) throw new Error('Sign in again before enabling notifications.')
    const operation = { ...captured, intent }
    await assertOperation(operation)
    const publicKey = await getWebPushPublicKey()
    await assertOperation(operation)
    if (!publicKey) return 'unavailable'
    const worker = await registration()
    await assertOperation(operation)
    if (!worker) return 'unsupported'
    let subscription = await worker.pushManager.getSubscription()
    await assertOperation(operation)
    if (!subscription || prior.reason === 'disabled' || subscription.endpoint === intent.retiredEndpoint || !sameKey(subscription, publicKey)) subscription = await replaceSubscription(worker, subscription, publicKey, operation)
    subscription = await reconcileSubscription(worker, subscription, publicKey, operation)
    if (!await confirmRegistration(worker, subscription, publicKey, operation)) {
        subscription = await reconcileSubscription(worker, subscription, publicKey, operation, true)
        if (!await confirmRegistration(worker, subscription, publicKey, operation)) {
            throw new Error('This browser did not keep the notification registration. Tap Retry.')
        }
    }
    if (intent.retiringEndpoint) await clearWebPushRetiring(intent, intent.retiringEndpoint)
        .catch((error) => console.warn('Could not clear the previous notification retirement.', error))
    return 'on'
}

export async function prepareWebPushLogin(): Promise<WebPushIntent | null> {
    if (!hasPushApi()) return null
    try { return await captureWebPushIntent() }
    catch (error) { console.warn('Notification storage is unavailable.', error); return null }
}

async function retryPendingRetirement(worker: ServiceWorkerRegistration, intent: WebPushIntent): Promise<boolean> {
    const endpoint = intent.retiringEndpoint
    if (!endpoint) return false
    const subscription = await worker.pushManager.getSubscription()
    if (!subscription || subscription.endpoint !== endpoint) {
        await clearWebPushRetiring(intent, endpoint)
        return false
    }
    try {
        if (!await subscription.unsubscribe()) return true
    } catch { return true }
    await clearWebPushRetiring(intent, endpoint)
    return false
}

async function retireOtherOwnerDevice(previous: WebPushIntent, ownerId: string): Promise<void> {
    let subscription: PushSubscription | null = null
    try {
        const worker = await registration()
        if (sessionOwner() !== ownerId) return
        subscription = await worker?.pushManager.getSubscription() ?? null
        if (!subscription || sessionOwner() !== ownerId) return
        if (await subscription.unsubscribe()) return
    } catch (error) { console.warn('Previous notification registration cleanup failed.', error) }
    if (subscription) await markWebPushRetiring(previous, subscription.endpoint)
        .catch((error) => console.warn('Could not record the pending notification retirement.', error))
}

export async function completeWebPushLogin(previous: WebPushIntent | null, ownerId: string): Promise<void> {
    if (!previous) return
    try {
        if (previous.ownerId !== null && previous.ownerId !== ownerId) await retireOtherOwnerDevice(previous, ownerId)
        const intent = await admitWebPushIntent(previous, ownerId, 'login')
        if (intent?.allowed) void syncWebPushSubscription().catch((error) => console.warn('Web push re-sync failed.', error))
    } catch (error) { console.warn('Notification registration remains off.', error) }
}

type LogoutCleanup = { ownerId: string; accessToken: string | null }

async function detach(reason: 'logout' | 'disabled', authCurrent: () => boolean = () => true, logout?: LogoutCleanup): Promise<void> {
    if (!hasPushApi() || !authCurrent()) return
    operationGeneration += 1
    const ownerId = logout ? logout.ownerId : sessionOwner() ?? null

    const sessionOwnerNow = logout ? null : ownerId
    const capturedGeneration = sessionGeneration()
    const capturedOperation = operationGeneration
    let closedIntent: WebPushIntent | null = null
    let closeError: unknown
    const stillOwner = () => sessionOwner() === sessionOwnerNow && sessionGeneration() === capturedGeneration
        && operationGeneration === capturedOperation && authCurrent()
    try {
        const expected = await captureWebPushIntent()
        if (!stillOwner()) return
        closedIntent = await closeWebPushIntent(ownerId, reason, expected, stillOwner)
        if (!closedIntent) return
    } catch (error) { closeError = error }
    const stillCurrent = async () => {
        if (!stillOwner()) return false
        if (!closedIntent) return true
        const current = await captureWebPushIntent()
        return stillOwner() && current.revision === closedIntent.revision
    }
    if (!await stillCurrent()) return
    const worker = await registration()
    if (!await stillCurrent()) return
    const subscription = await worker?.pushManager.getSubscription()
    if (!await stillCurrent()) return
    if (!subscription) { if (closeError) throw closeError; return }
    const unsubscribe = async () => {
        if (!await stillCurrent()) return
        if (closedIntent && !await retireWebPushEndpoint(closedIntent, subscription.endpoint)) return
        if (!stillOwner()) return
        if (!await subscription.unsubscribe()) throw new Error('Could not stop browser notifications. Please retry.')
    }
    try {
        if (!ownerId) throw new Error('Sign in to remove this notification registration.')

        if (logout && !logout.accessToken) throw new Error('Server notification cleanup needs a session.')
        const beforeSend = async () => { if (!await stillCurrent()) throw new Error('Your notification action changed. Please retry.') }
        const receipt = await apiPost<RegistrationReceipt>('/profile/web-push/unsubscribe', { endpoint: subscription.endpoint },
            logout ? { accessToken: logout.accessToken ?? undefined, beforeSend } : { expectedUserId: ownerId, beforeSend })

        if (closedIntent) await remember(subscription.endpoint, receipt, null)
    } catch (error) {
        await unsubscribe()
        throw error
    }
    if (reason === 'disabled' || !closedIntent) await unsubscribe()
    if (closeError) throw closeError
}

export async function detachWebPushFromAccount(logout: LogoutCleanup, stillCurrent?: () => boolean): Promise<void> {
    await detach('logout', stillCurrent, logout)
}

export async function disableWebPush(): Promise<void> { await detach('disabled') }

export async function syncWebPushSubscription(): Promise<void> {
    if (!hasPushApi()) return
    const captured = identity()
    const intent = await captureWebPushIntent()
    if (intent.ownerId !== captured.ownerId) return
    const worker = await registration()
    if (!worker) return
    if (intent.retiringEndpoint && await retryPendingRetirement(worker, intent)) return
    if (Notification.permission !== 'granted' || !intent.allowed) return
    const operation = { ...captured, intent }
    await assertOperation(operation)
    let subscription = await worker.pushManager.getSubscription()
    await assertOperation(operation)
    if (!subscription) {
        if (!intent.pushEnabled) return
        const publicKey = await getWebPushPublicKey()
        await assertOperation(operation)
        if (!publicKey) return
        subscription = await replaceSubscription(worker, null, publicKey, operation)
        await reconcileSubscription(worker, subscription, publicKey, operation)
        return
    }
    if (subscription.endpoint === intent.retiredEndpoint) throw new Error('Enable notifications again to replace the previous registration.')
    const publicKey = await getWebPushPublicKey()
    await assertOperation(operation)
    if (!publicKey) return
    if (!sameKey(subscription, publicKey)) throw new Error('Notification keys changed. Enable notifications again.')
    await reconcileSubscription(worker, subscription, publicKey, operation)
}

export async function sendTestWebPush(): Promise<{ sent: number; pruned: number; failed: number }> {
    const captured = identity()
    const intent = await captureWebPushIntent()
    const operation = { ...captured, intent }
    await assertOperation(operation)
    const worker = await registration()
    const subscription = await worker?.pushManager.getSubscription()
    await assertOperation(operation)
    if (!worker || !subscription || !intent.allowed || intent.ownerId !== captured.ownerId
        || subscription.endpoint === intent.retiredEndpoint || subscription.endpoint === intent.retiringEndpoint) {
        return { sent: 0, pruned: 0, failed: 0 }
    }
    const keys = subscription.toJSON().keys
    // A test is for this browser now. Never queue subscription keys for offline replay.
    return apiReadPost('/profile/web-push/test', {
        endpoint: subscription.endpoint, p256dh: keys?.p256dh ?? '', auth: keys?.auth ?? '',
    }, {
        expectedUserId: captured.ownerId,
        beforeSend: async () => {
            const latest = await worker.pushManager.getSubscription()
            await assertOperation(operation)
            if (!latest || !sameSubscription(latest, subscription)) throw new Error('Notification registration changed. Try again.')
        },
    })
}
