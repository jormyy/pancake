import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useScreenView } from '@/hooks/use-screen-view'
import { useBrowserReadActivity } from '@/hooks/use-browser-read-activity'
import { listenForProfileUpdates } from '@/lib/profile-updates'
import { DEFAULT_NOTIFICATION_PREFERENCES, notificationJobPreferences, type NotificationPreferences } from '@/lib/notification-preferences'
import { mutationSnapshot, subscribeMutations, type QueuedMutation } from '@/lib/cache/mutation-queue'
import { cachedScreenView } from '@/lib/cache/screen-cache'
import { useSessionGeneration } from '@/hooks/use-session-generation'
import type { Profile } from '@/types/database'

type ProfileView = { profile: Profile | null; preferences: NotificationPreferences }

const noJobs: readonly QueuedMutation[] = []
const emptySnapshot = () => noJobs
const noSubscription = () => () => {}

export function useProfileResource(userId: string | undefined, resourceType: 'profile' | 'preferences' = 'profile') {
    const activity = useBrowserReadActivity()
    const generation = useSessionGeneration()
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

    const owner = JSON.stringify([userId, generation, resourceType, activity.revision])
    // While offline the profile view is unsubscribed, but a send already in flight can still commit.
    const data = resourceType === 'preferences' && userId && !activity.active
        ? cachedScreenView<ProfileView>({ accountId: userId, screen: 'profile' })?.value ?? view.data : view.data
    const [edit, setEdit] = useState<{ owner: string; data?: ProfileView; value: NotificationPreferences }>()
    const base = data?.preferences ?? DEFAULT_NOTIFICATION_PREFERENCES
    const setPreferences = useCallback((update: React.SetStateAction<NotificationPreferences>) => {
        setEdit(previous => {
            const current = previous?.owner === owner && previous.data === data ? previous.value : base
            return { owner, data, value: typeof update === 'function' ? update(current) : update }
        })
    }, [owner, data, base])
    // Replay is the sole list of optimistic changes, even across a new visit or a cold start.
    const watch = resourceType === 'preferences' && !!userId
    const jobs = useSyncExternalStore(watch ? subscribeMutations : noSubscription, watch ? mutationSnapshot : emptySnapshot, emptySnapshot)
    let preferences = edit?.owner === owner && edit.data === data ? edit.value : base
    if (watch) for (const job of jobs) {
        if (job.status === 'pending') preferences = notificationJobPreferences(job, userId, preferences) ?? preferences
    }
    const retryProfile = useCallback(async () => {
        setEdit(undefined)
        await refreshView(true)
    }, [refreshView])
    return { profile, preferences, profileLoaded: view.loaded, profileError: view.error?.message ?? null, retryProfile, setProfile, setPreferences }
}
