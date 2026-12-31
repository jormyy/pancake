import { notificationEvents, notificationCategories, notificationEnabled, type NotificationCategory, type NotificationEvent } from '@/supabase/functions/_shared/notificationsPreferences'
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

export function createNotificationPreferenceWriter(
    write: (changes: PreferenceChanges) => Promise<void>,
) {
    let queue: Promise<void> = Promise.resolve()
    let failed: PreferenceChanges | undefined
    return {
        enqueue(changes: PreferenceChanges): Promise<void> {
            const previous = queue
            const task: Promise<void> = withPwaMutation('notification preferences', () => previous.catch(() => undefined).then(async () => {
                // A later tap made during a failed save still includes that unsaved edit
                // on screen. Carry only those pending switches, never confirmed ones.
                const patch = failed ? {
                    ...failed, ...changes,
                    categories: { ...failed.categories, ...changes.categories },
                    events: { ...failed.events, ...changes.events },
                } : changes
                failed = undefined
                try { await write(patch) }
                catch (error) {
                    if (queue !== task) failed = patch
                    throw error
                }
            }))
            queue = task
            return task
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

export async function updateNotificationPreferences(
    userId: string,
    changes: PreferenceChanges,
): Promise<void> {
    return withPwaMutation('updateNotificationPreferences', async () => {
        const { error } = await supabase.rpc('save_client_settings_atomic', {
            p_kind: 'notification_patch', p_settings: { userId, ...changes },
        })
        if (error) throw error
    })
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
