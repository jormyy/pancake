import { notificationEvents, notificationCategories, notificationEnabled, type NotificationCategory, type NotificationEvent } from '@/supabase/functions/_shared/notificationsPreferences'
import { requestId } from '@/lib/api-client'
import { mutationBadgeSnapshot, mutationRowIds, queueMutation } from '@/lib/cache/mutation-queue'
import { withPwaMutation } from '@/lib/shared/pwa-mutation'
import { supabase } from '@/lib/supabase'

export type NotificationPreferences = {
    tradeEnabled: boolean
    waiverEnabled: boolean
    draftEnabled: boolean
    activityEnabled: boolean
    masterEnabled?: boolean
    categories?: Partial<Record<NotificationCategory, boolean>>
    events?: Partial<Record<NotificationEvent, boolean>>
}

export type PreferenceChanges = Partial<NotificationPreferences>

export function notificationPreferenceChanges(before: NotificationPreferences, after: NotificationPreferences): PreferenceChanges {
    const changes: PreferenceChanges = {}
    if (before.masterEnabled !== after.masterEnabled) changes.masterEnabled = after.masterEnabled
    for (const { key } of notificationEvents) {
        const value = after.events?.[key]
        if (value !== undefined && value !== before.events?.[key]) (changes.events ??= {})[key] = value
    }
    // Restoring one legacy activity category also seeds its siblings locally. Compare
    // effective switches so a second device cannot overwrite an intervening opt-in.
    if (before.categories !== after.categories) {
        const previous = preferenceRow(before), next = preferenceRow(after)
        for (const key of Object.keys(notificationCategories) as NotificationCategory[]) {
            const enabled = notificationEnabled(next, key)
            if (enabled !== notificationEnabled(previous, key)) (changes.categories ??= {})[key] = enabled
        }
    }
    return changes
}

function retryVisibleChanges(failed: PreferenceChanges, shown: PreferenceChanges, changes: PreferenceChanges): PreferenceChanges {
    // A background return can replace a pending choice before its save fails. A later tap
    // must not retry an opt-in the person no longer sees, even under a new request ID.
    const patch = { ...changes }
    if (failed.masterEnabled !== undefined && failed.masterEnabled === shown.masterEnabled) {
        patch.masterEnabled ??= failed.masterEnabled
    }
    // The master switch disables the category controls without changing their positions.
    // A legacy activity opt-out, however, makes even a stored-on category appear off.
    const displayed = preferenceRow({ ...DEFAULT_NOTIFICATION_PREFERENCES, ...shown, masterEnabled: true })
    for (const key of Object.keys(failed.categories ?? {}) as NotificationCategory[]) {
        const value = failed.categories?.[key]
        if (value === notificationEnabled(displayed, key)) patch.categories = { [key]: value, ...patch.categories }
    }
    for (const key of Object.keys(failed.events ?? {}) as NotificationEvent[]) {
        const value = failed.events?.[key]
        if (value !== undefined && value === shown.events?.[key]) patch.events = { [key]: value, ...patch.events }
    }
    return patch
}

type Admission<T> = { admitted: boolean; completion: Promise<T> }

export function createNotificationPreferenceWriter<T>(
    write: (changes: PreferenceChanges, id: string) => Promise<T>,
) {
    const pending = new Map<string, { patch: PreferenceChanges; transfer: (save: Admission<T>) => void }>()
    let queue: Promise<T | void> = Promise.resolve()
    let failed: PreferenceChanges | undefined
    return {
        enqueue(changes: PreferenceChanges, shown: PreferenceChanges = changes): Promise<T> {
            const previous = queue
            // Hold updates only until the RPC settles or device storage takes over. The
            // caller still needs the eventual server receipt, not just local admission.
            const task: Promise<T> = withPwaMutation('notification preferences', id => new Promise<Admission<T>>((resolve, reject) => {
                const job = { patch: changes, transfer: resolve }
                pending.set(id, job)
                void previous.catch(() => undefined).then(async () => {
                    if (!pending.has(id)) return
                    try {
                        job.patch = failed ? retryVisibleChanges(failed, shown, changes) : changes
                        failed = undefined
                        const receipt = await write(job.patch, id)
                        resolve({ admitted: true, completion: Promise.resolve(receipt) })
                    } catch (error) {
                        if (pending.has(id) && queue !== task) failed = job.patch
                        reject(error)
                    } finally { pending.delete(id) }
                })
            })).then(save => save.completion)
            queue = task
            return task
        },
        enqueueOffline(changes: PreferenceChanges, store: (patch: PreferenceChanges, id: string) => Admission<T>): Admission<T> {
            // Even the in-flight RPC can join replay on a lost reply. Reserve its original
            // receipt and every waiting tap first, or an older choice can land last.
            for (const [id, job] of pending) {
                const saved = store(job.patch, id)
                if (!saved.admitted) return saved
                pending.delete(id)
                job.transfer(saved)
            }
            return store(changes, requestId())
        },
    }
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
    tradeEnabled: true,
    waiverEnabled: true,
    draftEnabled: true,
    activityEnabled: true,
    masterEnabled: true,
    categories: {},
    events: {},
}

function notificationPatch(userId: string, changes: PreferenceChanges) {
    return { p_kind: 'notification_patch', p_settings: { userId, ...changes } }
}

export function storeOfflineNotificationPreferences(userId: string, changes: PreferenceChanges, id = requestId()) {
    // The SDK can wait for a token across a reload or account switch. Use the existing
    // RPC replay envelope before that lookup, while the tap still owns the session.
    const body = notificationPatch(userId, changes)
    const completion = queueMutation<unknown>({
        accountId: userId, leagueId: null, transport: 'rpc', rowIds: mutationRowIds(body),
        path: '/rest/v1/rpc/save_client_settings_atomic', body: JSON.stringify(body),
    }, id)
    // The queue publishes synchronously only after saving the entry; its Promise waits for the server.
    const admitted = mutationBadgeSnapshot().some(job => job.accountId === userId && job.id === id)
    return { admitted, completion: completion.then(() => changes) }
}

export async function updateNotificationPreferences(
    userId: string,
    changes: PreferenceChanges,
    id = requestId(),
): Promise<PreferenceChanges> {
    return withPwaMutation('updateNotificationPreferences', async () => {
        const { error } = await supabase.rpc('save_client_settings_atomic', notificationPatch(userId, changes))
            .setHeader('x-request-id', id)
        if (error) throw error
        return changes
    }, { requestId: id })
}

export function applyNotificationChanges(base: NotificationPreferences, changes: PreferenceChanges) {
    let next: NotificationPreferences = { ...base, ...changes, categories: base.categories, events: { ...base.events, ...changes.events } }
    for (const key of Object.keys(changes.categories ?? {}) as NotificationCategory[]) {
        const enabled = changes.categories?.[key]
        if (enabled !== undefined) next = setNotificationCategory(next, key, enabled)
    }
    return next
}

export { notificationEvents, notificationCategories }
export type { NotificationCategory, NotificationEvent }

function preferenceRow(preferences: NotificationPreferences) {
    return {
        trade_enabled: preferences.tradeEnabled,
        waiver_enabled: preferences.waiverEnabled,
        draft_enabled: preferences.draftEnabled,
        activity_enabled: preferences.activityEnabled,
        master_enabled: preferences.masterEnabled,
        category_settings: preferences.categories,
        event_settings: preferences.events,
    }
}

export function eventEnabled(preferences: NotificationPreferences, event: NotificationEvent): boolean {
    const definition = notificationEvents.find(item => item.key === event)!
    return notificationEnabled(preferenceRow(preferences), definition.category, event)
}

export function setNotificationCategory(
    preferences: NotificationPreferences,
    category: NotificationCategory,
    enabled: boolean,
): NotificationPreferences {
    const next = { ...preferences, categories: { ...preferences.categories, [category]: enabled } }
    if (category === 'trade') next.tradeEnabled = enabled
    else if (category === 'waiver') next.waiverEnabled = enabled
    else if (category === 'draft') next.draftEnabled = enabled
    else if (enabled && !preferences.activityEnabled) {
        next.activityEnabled = true
        next.categories = { ...next.categories, player: false, lineup: false, matchup: false, playoff: false, league: false, [category]: true }
    }
    return next
}

export async function publishLeagueAnnouncement(leagueId: string, body: string, requestId: string): Promise<void> {
    await withPwaMutation('league announcement', async () => {
        const { error } = await supabase.rpc('notif_publish_announcement_atomic', { p_league_id: leagueId, p_body: body, p_request_id: requestId })
        if (error) throw error
    })
}
