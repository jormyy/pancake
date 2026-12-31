import { useCallback, useEffect, useState } from 'react'
import { useScreenView } from '@/hooks/use-screen-view'
import { useBrowserReadActivity } from '@/hooks/use-browser-read-activity'
import { listenForProfileUpdates } from '@/lib/profile-updates'
import { DEFAULT_NOTIFICATION_PREFERENCES, type NotificationPreferences } from '@/lib/notification-preferences'
import { sessionGeneration } from '@/lib/session-cache-registry'
import type { Profile } from '@/types/database'

type ProfileView = { profile: Profile | null; preferences: NotificationPreferences }

// A cached view can reopen before revalidation. Never promote an optimistic edit
// into that view: the server may reject it after the screen has closed.
const savedPreferences = new WeakMap<ProfileView, NotificationPreferences>()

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

    // A background profile response can predate the tap even if it finishes later.
    const visit = JSON.stringify([userId, sessionGeneration(), activity.revision, resourceType])
    const [edit, setEdit] = useState<{ visit: string; value: NotificationPreferences; saved?: Promise<boolean> }>()
    const cached = view.data && savedPreferences.get(view.data)
    const base = cached ?? view.data?.preferences ?? DEFAULT_NOTIFICATION_PREFERENCES
    const currentEdit = edit?.visit === visit ? edit : undefined
    const preferences = currentEdit?.value ?? base
    const setPreferences = useCallback((update: React.SetStateAction<NotificationPreferences>, saved?: Promise<boolean>) => {
        setEdit(previous => ({ visit, saved, value: typeof update === 'function' ? update(previous?.visit === visit ? previous.value : base) : update }))
    }, [visit, base])
    useEffect(() => {
        const data = view.data
        if (data && currentEdit?.saved) void currentEdit.saved.then(ok => {
            if (ok) savedPreferences.set(data, currentEdit.value)
        })
    }, [view.data, currentEdit])
    const retryProfile = useCallback(async () => {
        setEdit(undefined)
        await refreshView(true)
    }, [refreshView])
    return { profile, preferences, profileLoaded: view.loaded, profileError: view.error?.message ?? null, retryProfile, setProfile, setPreferences }
}
