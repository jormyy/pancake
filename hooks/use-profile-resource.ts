import { useCallback, useEffect, useState } from 'react'
import { useScreenView } from '@/hooks/use-screen-view'
import { useBrowserReadActivity } from '@/hooks/use-browser-read-activity'
import { listenForProfileUpdates } from '@/lib/profile-updates'
import { DEFAULT_NOTIFICATION_PREFERENCES, type NotificationPreferences } from '@/lib/notification-preferences'
import { sessionGeneration } from '@/lib/session-cache-registry'
import type { Profile } from '@/types/database'

type ProfileView = { profile: Profile | null; preferences: NotificationPreferences }

// Reopening can reuse the same cached view before revalidation. Keep its edits in memory
// only: the settings writer, not the screen cache, owns persistence and failure recovery.
const editedPreferences = new WeakMap<ProfileView, NotificationPreferences>()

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

    // A background profile response may predate the edit. During this visit each full-row
    // save must build on the last edit, not on the response that happened to finish last.
    const visit = JSON.stringify([userId, sessionGeneration(), activity.revision, resourceType])
    const [edit, setEdit] = useState<{ visit: string; value: NotificationPreferences }>()
    const cached = view.data && editedPreferences.get(view.data)
    const base = cached ?? view.data?.preferences ?? DEFAULT_NOTIFICATION_PREFERENCES
    const currentEdit = edit?.visit === visit ? edit.value : undefined
    const preferences = currentEdit ?? base
    const setPreferences = useCallback((update: React.SetStateAction<NotificationPreferences>) => {
        setEdit(previous => ({ visit, value: typeof update === 'function' ? update(previous?.visit === visit ? previous.value : base) : update }))
    }, [visit, base])
    useEffect(() => {
        if (view.data && currentEdit) editedPreferences.set(view.data, currentEdit)
    }, [view.data, currentEdit])
    const retryProfile = useCallback(async () => {
        if (view.data) editedPreferences.delete(view.data)
        setEdit(undefined)
        await refreshView(true)
    }, [refreshView, view.data])
    return { profile, preferences, profileLoaded: view.loaded, profileError: view.error?.message ?? null, retryProfile, setProfile, setPreferences }
}
