import { notificationEvents, notificationCategories, notificationEnabled, type NotificationCategory, type NotificationEvent } from '@/supabase/functions/_shared/notificationsPreferences'
import { requestId } from '@/lib/api-client'
import { mutationBadgeSnapshot, mutationRowIds, queueMutation, type QueuedMutation } from '@/lib/cache/mutation-queue'
import { isOnline } from '@/lib/lifecycle'
import { withPwaMutation } from '@/lib/shared/pwa-mutation'
import { cachedScreenView, invalidateScreenView, saveScreenView } from '@/lib/cache/screen-cache'

export type NotificationPreferences = {
    tradeEnabled: boolean
    waiverEnabled: boolean
    draftEnabled: boolean
    activityEnabled: boolean
    masterEnabled?: boolean
    categories?: Partial<Record<NotificationCategory, boolean>>
    events?: Partial<Record<NotificationEvent, boolean>>
}

type PreferenceChanges = Partial<NotificationPreferences>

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

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
    tradeEnabled: true,
    waiverEnabled: true,
    draftEnabled: true,
    activityEnabled: true,
    masterEnabled: true,
    categories: {},
    events: {},
}

const settingsPath = '/rest/v1/rpc/save_client_settings_atomic'

export function notificationJobPreferences(job: QueuedMutation, userId: string, base: NotificationPreferences): NotificationPreferences | undefined {
    if (job.accountId !== userId || job.transport !== 'rpc' || job.path !== settingsPath) return
    let body: { p_kind?: string; p_settings?: PreferenceChanges & { userId?: string } }
    try { body = JSON.parse(job.body) } catch { return }
    if (body?.p_settings?.userId !== userId) return
    const { masterEnabled, categories, events, tradeEnabled, waiverEnabled, draftEnabled, activityEnabled } = body.p_settings
    if (body.p_kind === 'notifications') {
        if (typeof tradeEnabled !== 'boolean' || typeof waiverEnabled !== 'boolean'
            || typeof draftEnabled !== 'boolean' || typeof activityEnabled !== 'boolean') return
        return { tradeEnabled, waiverEnabled, draftEnabled, activityEnabled, masterEnabled: masterEnabled ?? true,
            categories: categories ?? {}, events: events ?? {} }
    }
    if (body.p_kind === 'notification_patch') {
        return applyNotificationChanges(base, { ...(typeof masterEnabled === 'boolean' && { masterEnabled }), categories, events })
    }
}

// A Retry or a cold replay has no waiting component. Patch only a confirmed cached profile,
// then fence off older profile reads and recheck for changes made by another device.
export function confirmNotificationPreferences(job: QueuedMutation) {
    if (job.path !== settingsPath) return
    const scope = { accountId: job.accountId, screen: 'profile' } as const
    const cached = cachedScreenView<{ preferences: NotificationPreferences }>(scope)
    const preferences = notificationJobPreferences(job, job.accountId, cached?.value.preferences ?? DEFAULT_NOTIFICATION_PREFERENCES)
    if (!preferences) return
    if (cached) saveScreenView(scope, { ...cached.value, preferences }, cached.version)
    invalidateScreenView(scope)
}

export function updateNotificationPreferences(userId: string, changes: PreferenceChanges, id = requestId()) {
    // Persist before any SDK lookup. First send, guarded retry and replay all use this one envelope.
    const body = { p_kind: 'notification_patch', p_settings: { userId, ...changes } }
    const completion = queueMutation<unknown>({
        accountId: userId, leagueId: null, transport: 'rpc', rowIds: mutationRowIds(body),
        path: settingsPath, body: JSON.stringify(body),
    }, id, { independent: isOnline() })
    const admitted = mutationBadgeSnapshot().some(job => job.accountId === userId && job.id === id)
    return { admitted, completion }
}

function applyNotificationChanges(base: NotificationPreferences, changes: PreferenceChanges) {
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
        const { supabase } = await import('@/lib/supabase')
        const { error } = await supabase.rpc('notif_publish_announcement_atomic', { p_league_id: leagueId, p_body: body, p_request_id: requestId })
        if (error) throw error
    })
}
