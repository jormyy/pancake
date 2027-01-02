import { confirmProfileName, savedProfileNames } from '@/lib/cache/screen-cache'

type ProfileUpdate = { display_name?: string; avatar_url?: string }
type Subscription = { userId: string; receive: (update: ProfileUpdate) => void }
const subscriptions = new Set<Subscription>()

export function listenForProfileUpdates(userId: string, receive: Subscription['receive']): () => void {
    const subscription = { userId, receive }
    subscriptions.add(subscription)
    return () => { subscriptions.delete(subscription) }
}

export type NameSave = { order: number; names: Set<string> }
let order = 0
let confirmed: { userId: string; order: number; name: string } | undefined

/** Called before a name is sent. Its reply may replace only the names saved by then, or by an earlier save. */
export function startNameSave(userId: string): NameSave {
    return { order: ++order, names: savedProfileNames(userId) }
}

export function notifyProfileUpdated(userId: string, update: ProfileUpdate, save = startNameSave(userId)): void {
    if (update.display_name !== undefined) {
        const earlier = confirmed?.userId === userId && confirmed.order < save.order ? confirmed.name : undefined
        const kept = confirmProfileName(userId, update.display_name, name => save.names.has(name) || name === earlier)
        if (kept) confirmed = { userId, order: save.order, name: update.display_name }
    }
    for (const subscription of subscriptions) {
        if (subscription.userId === userId) subscription.receive(update)
    }
}
