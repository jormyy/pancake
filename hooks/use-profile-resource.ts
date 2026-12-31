import { useCallback, useEffect, useState } from 'react'
import { useScreenView } from '@/hooks/use-screen-view'
import { useBrowserReadActivity } from '@/hooks/use-browser-read-activity'
import { listenForProfileUpdates } from '@/lib/profile-updates'
import { applyNotificationChanges, DEFAULT_NOTIFICATION_PREFERENCES, type NotificationPreferences, type PreferenceChanges } from '@/lib/notification-preferences'
import { sessionGeneration } from '@/lib/session-cache-registry'
import type { Profile } from '@/types/database'

type ProfileView = { profile: Profile | null; preferences: NotificationPreferences }

// A cached view can reopen before revalidation. Never promote an optimistic edit
// into that view: the server may reject it after the screen has closed.
const savedPreferences = new WeakMap<ProfileView, NotificationPreferences>()
type PreferenceWrite = { offline: boolean; changes: PreferenceChanges; saved: Promise<PreferenceChanges | undefined> }
type Edit = {
    owner: string
    revision: number
    writes: PreferenceWrite[]
    confirmed?: PreferenceChanges
    local?: { data?: ProfileView; value: NotificationPreferences }
}

function displayed(data: ProfileView | undefined, edit?: Edit) {
    // A receipt can update the same cached object. Read it again when the edit changes, not just when data changes.
    const base = (data && savedPreferences.get(data)) ?? data?.preferences ?? DEFAULT_NOTIFICATION_PREFERENCES
    if (!edit) return base
    if (edit.local && edit.local.data === data) return edit.local.value
    const saved = edit.confirmed ? applyNotificationChanges(base, edit.confirmed) : base
    return edit.writes.reduce((result, item) => applyNotificationChanges(result, item.changes), saved)
}

function remember(data: ProfileView, changes: PreferenceChanges) {
    const base = savedPreferences.get(data) ?? data.preferences ?? DEFAULT_NOTIFICATION_PREFERENCES
    savedPreferences.set(data, applyNotificationChanges(base, changes))
}

export function useProfileResource(userId: string | undefined, resourceType: 'profile' | 'preferences' = 'profile') {
    const activity = useBrowserReadActivity()
    const view = useScreenView<ProfileView>(userId ? { accountId: userId, screen: 'profile' } : null, activity.active)
    const refreshView = view.refresh
    const [profilePatch, setProfilePatch] = useState<{ owner?: string; base?: ProfileView; value: Profile | null }>()
    const selected = profilePatch?.owner === userId && profilePatch?.base === view.data ? profilePatch : undefined
    const profile = selected?.value ?? view.data?.profile ?? null
    const setProfile = useCallback((update: React.SetStateAction<Profile | null>) => {
        setProfilePatch(previous => {
            const local = previous?.owner === userId && previous?.base === view.data ? previous : undefined
            const current = local?.value ?? view.data?.profile ?? null
            return { owner: userId, base: view.data, value: typeof update === 'function' ? update(current) : update }
        })
    }, [userId, view.data])
    useEffect(() => userId && resourceType === 'profile' ? listenForProfileUpdates(userId, change => { setProfile(previous => previous ? { ...previous, ...change } : previous) }) : undefined, [userId, resourceType, setProfile])

    const owner = JSON.stringify([userId, sessionGeneration(), resourceType])
    const { revision } = activity
    const [edit, setEdit] = useState<Edit>()
    // A reconnect starts a new read, not a new account. Only admitted offline writes still waiting
    // for a result may outlive the old visit; settled fields belong to the next server snapshot.
    if (edit && (edit.owner !== owner || edit.revision !== revision)) {
        const writes = edit.owner === owner ? edit.writes.filter(item => item.offline) : []
        setEdit(writes.length ? { owner, revision, writes } : undefined)
    }
    const data = view.data
    const preferences = displayed(data, edit)
    const confirmed = edit?.confirmed
    useEffect(() => {
        // A pre-save read can replace the cached object during this visit. Carry just its confirmed fields.
        if (data && confirmed) remember(data, confirmed)
    }, [data, confirmed])
    const setPreferences = useCallback((update: React.SetStateAction<NotificationPreferences>, write?: PreferenceWrite) => {
        setEdit(previous => {
            const value = typeof update === 'function' ? update(displayed(data, previous)) : update
            return { owner, revision, local: { data, value }, confirmed: previous?.confirmed,
                writes: write ? [...(previous?.writes ?? []), write] : [] }
        })
        if (!write || !data) return
        // Subscribe at the tap: a batched render or closing Settings must not drop an earlier receipt.
        const settle = (receipt: PreferenceChanges | undefined) => {
            if (receipt) remember(data, receipt)
            setEdit(previous => {
                if (!previous?.writes.includes(write)) return previous
                const writes = previous.writes.filter(item => item !== write)
                const prior = previous.confirmed
                const confirmed = receipt ? {
                    ...prior, ...receipt,
                    categories: { ...prior?.categories, ...receipt.categories },
                    events: { ...prior?.events, ...receipt.events },
                } : prior
                return { owner, revision: previous.revision, writes, confirmed }
            })
        }
        void write.saved.then(settle)
    }, [owner, revision, data])
    const retryProfile = useCallback(async () => {
        setEdit(undefined)
        await refreshView(true)
    }, [refreshView])
    return { profile, preferences, profileLoaded: view.loaded, profileError: view.error?.message ?? null, retryProfile, setProfile, setPreferences }
}
