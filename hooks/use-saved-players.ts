import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useScope } from '@/hooks/use-scope'
import { useSessionGeneration } from '@/hooks/use-session-generation'
import { listenForLeagueChanges } from '@/lib/league-changes'
import { fetchSavedPlayerIds, normalizeSavedPlayerIds, readSavedPlayersCache, setPlayerSaved, writeSavedPlayersCache } from '@/lib/saved-players'
import { onSessionCachesCleared, sessionGeneration } from '@/lib/session-cache-registry'
import { decide } from '@/lib/decision'
import { onLifecycle, readsAllowed } from '@/lib/lifecycle'

type Membership = {
    savedIds: Set<string>
    confirmedIds: ReadonlySet<string>
    savedIdList: string[]
    loading: boolean
    verified: boolean
    error: string | null
    pendingIds: Set<string>
}

export type SavedPlayersState = Membership & {
    toggleSave: (playerId: string) => Promise<void>
    refresh: () => Promise<void>
}

type Options = {
    accountId?: string | null
    leagueId?: string | null
    memberId?: string | null
    enabled?: boolean
    online?: boolean
}

function apply(ids: Set<string>, id: string, saved: boolean) {
    if (saved) ids.add(id)
    else ids.delete(id)
}

// A profile and the list it returns to can mount on opposite sides of the same write.
// Persist only confirmed membership; the shared overlay survives that handoff, not sign-out.
const memberships = new Map<string, ReturnType<typeof createMembership>>()
onSessionCachesCleared(() => {
    for (const store of memberships.values()) store.disconnect()
    memberships.clear()
})

function createMembership(key: string, generation: number, accountId: string, leagueId: string, memberId: string) {
    let confirmed = new Set(readSavedPlayersCache(accountId, leagueId, memberId))
    const pending = new Map<string, boolean>()
    const listeners = new Set<() => void>()
    let verified = false
    let readError: string | null = null
    let writeError: string | null = null
    let duringRead: Map<string, boolean> | null = null
    let invalidated = false
    let deferred = false
    let observers = 0
    let stop: (() => void) | undefined
    const snapshot = (): Membership => {
        const savedIds = new Set(confirmed)
        for (const [id, value] of pending) apply(savedIds, id, value)
        return {
            savedIds, savedIdList: normalizeSavedPlayerIds(savedIds), pendingIds: new Set(pending.keys()),
            confirmedIds: pending.size ? new Set(confirmed) : savedIds,
            loading: duringRead !== null, verified, error: writeError ?? readError,
        }
    }
    let current = snapshot()
    const publish = () => {
        current = snapshot()
        for (const notify of listeners) notify()
    }
    const live = (): boolean => generation === sessionGeneration() && memberships.get(key) === store
    const release = () => {
        if (!listeners.size && !pending.size && live()) memberships.delete(key)
    }
    const store = {
        getSnapshot: () => current,
        subscribe(notify: () => void) {
            listeners.add(notify)
            return () => { listeners.delete(notify); release() }
        },
        observe() {
            observers++
            if (!stop) {
                stop = listenForLeagueChanges(leagueId, change => {
                    // The initial read covers the synchronous catchup sent to a new listener.
                    if (!stop || !live()) return
                    if (change.topic !== 'catchup' && !change.changes?.some(({ scope }) =>
                        Array.isArray(scope.tables) && scope.tables.includes('player_watches'))) return
                    if (duringRead) invalidated = true
                    else void store.refresh()
                })
                const stopChanges = stop
                const stopResume = onLifecycle(['visible'], () => { if (deferred) void store.refresh() })
                stop = () => { stopChanges(); stopResume() }
                void store.refresh()
            }
            return () => { if (--observers === 0) store.disconnect() }
        },
        disconnect() {
            stop?.()
            stop = undefined
            invalidated = false
            deferred = false
        },
        async refresh() {
            if (!live()) return
            // Nothing can show a hidden page's answer, so the read waits for the return.
            deferred = !readsAllowed()
            if (deferred) return
            invalidated = false
            const changes = new Map<string, boolean>()
            duringRead = changes
            publish()
            try {
                const ids = await fetchSavedPlayerIds(leagueId, memberId)
                if (!live() || changes !== duringRead || invalidated) return
                confirmed = new Set(ids)
                // A read can have started before a successful write, even if it finishes last.
                for (const [id, value] of changes) apply(confirmed, id, value)
                writeSavedPlayersCache(accountId, leagueId, memberId, confirmed)
                readError = null
                verified = true
            } catch (cause) {
                if (!live() || changes !== duringRead || invalidated) return
                readError = cause instanceof Error ? cause.message : 'Could not load saved players.'
                verified = false
            } finally {
                if (live() && changes === duringRead) {
                    duringRead = null
                    // Collapse hints that arrived during this request into one newer read.
                    if (invalidated) void store.refresh()
                    else publish()
                }
            }
        },
        async toggle(playerId: string, online: boolean) {
            if (!live() || pending.has(playerId)) return
            if (!online) {
                writeError = 'Reconnect to update saved players.'
                publish()
                return
            }
            const saved = !confirmed.has(playerId)
            // Save is an explicit, idempotent set on a verified player. Never infer a removal from a cold cache.
            if (!verified && (!saved || !duringRead || readError)) return
            const decision = decide(saved ? 'save the player' : 'remove the saved player')
            pending.set(playerId, saved)
            writeError = null
            publish()
            try {
                const result = await setPlayerSaved(leagueId, playerId, saved)
                if (!live()) return
                if (result !== saved) throw new Error('Could not update saved player.')
                apply(confirmed, playerId, saved)
                duringRead?.set(playerId, saved)
                if (verified) writeSavedPlayersCache(accountId, leagueId, memberId, confirmed)
            } catch (cause) {
                if (live() && listeners.size) writeError = cause instanceof Error ? cause.message : 'Could not update saved player.'
                else decision.fail(cause)
            } finally {
                pending.delete(playerId)
                if (live()) publish()
                release()
            }
        },
    }
    return store
}

const empty: Membership = { savedIds: new Set(), confirmedIds: new Set(), savedIdList: [], loading: false, verified: false, error: null, pendingIds: new Set() }

export function useSavedPlayers({ accountId, leagueId, memberId, enabled = true, online = true }: Options): SavedPlayersState {
    const generation = useSessionGeneration()
    const scope = useScope(generation, accountId, leagueId, memberId, enabled, online)
    const resource = useMemo(() => {
        const key = JSON.stringify([generation, accountId, leagueId, memberId])
        const get = () => {
            if (!accountId || !leagueId || !memberId || generation !== sessionGeneration()) return
            let state = memberships.get(key)
            if (!state) {
                state = createMembership(key, generation, accountId, leagueId, memberId)
                memberships.set(key, state)
            }
            return state
        }
        return {
            get,
            subscribe: (notify: () => void) => get()?.subscribe(notify) ?? (() => {}),
            snapshot: () => get()?.getSnapshot() ?? empty,
        }
    }, [accountId, leagueId, memberId, generation])
    const state = useSyncExternalStore(resource.subscribe, resource.snapshot, resource.snapshot)
    const refresh = useCallback(async () => {
        if (enabled && online && scope.ticket().live()) await resource.get()?.refresh()
    }, [enabled, online, scope, resource])
    useEffect(() => {
        if (enabled && online) return resource.get()?.observe()
    }, [enabled, online, resource])
    const toggleSave = useCallback(async (playerId: string) => {
        if (enabled && scope.ticket().live()) await resource.get()?.toggle(playerId, online)
    }, [enabled, online, resource, scope])
    return { ...state, toggleSave, refresh }
}
