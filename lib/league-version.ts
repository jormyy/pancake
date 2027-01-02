import { listenForLeagueChanges } from '@/lib/league-changes'
import { onSessionCachesCleared, sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { API_URL } from '@/lib/shared/api-url'

export type LeagueVersionChange = { version: string; topic: string; scope: Record<string, unknown>; created_at: string }
export type LeagueVersionSnapshot = { version: string; changes: LeagueVersionChange[]; reset?: boolean; needsVerification?: boolean }
const snapshots = new Map<string, LeagueVersionSnapshot>()
const listeners = new Map<string, Set<(snapshot: LeagueVersionSnapshot) => void>>()
const stops = new Map<string, () => void>()
const tracking = new Map<string, { seeded: string | null; lower: string | null }>()
const authoritative = new Map<string, string>()
const empty: LeagueVersionSnapshot = { version: '0', changes: [] }
let versionGeneration = sessionGeneration()

function cursorState(leagueId: string): { seeded: string | null; lower: string | null } {
    let state = tracking.get(leagueId)
    if (!state) {
        state = { seeded: null, lower: null }
        tracking.set(leagueId, state)
    }
    return state
}

function commit(leagueId: string, snapshot: LeagueVersionSnapshot): LeagueVersionSnapshot {
    const persisted: LeagueVersionSnapshot = snapshot.reset === true
        ? { version: snapshot.version, changes: snapshot.changes }
        : snapshot
    snapshots.set(leagueId, persisted)
    authoritative.set(leagueId, snapshot.version)
    tracking.delete(leagueId)
    for (const listener of listeners.get(leagueId) ?? []) listener(snapshot)
    return snapshot
}

function resetLeagueVersion(leagueId: string, version: string): LeagueVersionSnapshot {
    return commit(leagueId, {
        version,
        changes: [{ version, topic: 'catchup', scope: {}, created_at: new Date().toISOString() }],
        reset: true,
    })
}

export function normalizeLeagueVersion(value: unknown): string {
    const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
    if (typeof text !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(text) || BigInt(text) > 9223372036854775807n) {
        throw new Error('Invalid league version')
    }
    return text
}

export function compareLeagueVersions(left: string, right: string): number {
    const a = BigInt(normalizeLeagueVersion(left))
    const b = BigInt(normalizeLeagueVersion(right))
    return a > b ? 1 : a < b ? -1 : 0
}

export function leagueVersionNeedsVerification(leagueId: string): boolean {
    const state = tracking.get(leagueId)
    return Boolean(state && (state.seeded !== null || state.lower !== null))
}

export function leagueVersionSnapshot(leagueId: string): LeagueVersionSnapshot {
    const snapshot = snapshots.get(leagueId) ?? empty
    return leagueVersionNeedsVerification(leagueId) ? { ...snapshot, needsVerification: true } : snapshot
}

export function seedLeagueVersion(leagueId: string, value: unknown): string {
    const version = normalizeLeagueVersion(value)
    const current = leagueVersionSnapshot(leagueId)
    if (compareLeagueVersions(version, current.version) <= 0) return current.version
    snapshots.set(leagueId, { version, changes: [] })
    const state = cursorState(leagueId)
    state.seeded = version
    state.lower = null
    return version
}

export function applyLeagueVersion(leagueId: string, value: unknown): LeagueVersionSnapshot {
    if (!value || typeof value !== 'object' || !('version' in value) || !('changes' in value)) throw new Error('Invalid league version response')
    const version = normalizeLeagueVersion(value.version)
    if (!Array.isArray(value.changes) || value.changes.length > 128) throw new Error('Invalid league changes')
    let previous = '0'
    const changes: LeagueVersionChange[] = value.changes.map(change => {
        if (!change || typeof change !== 'object' || typeof change.topic !== 'string'
            || !change.scope || typeof change.scope !== 'object' || Array.isArray(change.scope)
            || typeof change.created_at !== 'string') throw new Error('Invalid league change')
        const next = normalizeLeagueVersion(change.version)
        if (compareLeagueVersions(next, previous) <= 0 || compareLeagueVersions(next, version) > 0) throw new Error('Invalid league change order')
        previous = next
        return { version: next, topic: change.topic, scope: change.scope, created_at: change.created_at }
    })
    const current = leagueVersionSnapshot(leagueId)
    if (compareLeagueVersions(version, current.version) <= 0) return current
    const unseen = changes.filter(change => compareLeagueVersions(change.version, current.version) > 0)
    const gap = !unseen.length || BigInt(unseen[0].version) > BigInt(current.version) + 1n
        || unseen.at(-1)?.version !== version
        || unseen.some((change, index) => index > 0 && BigInt(change.version) !== BigInt(unseen[index - 1].version) + 1n)
    const snapshot = { version, changes: gap
        ? [{ version, topic: 'catchup', scope: {}, created_at: unseen.at(-1)?.created_at ?? new Date().toISOString() }]
        : unseen }

    return commit(leagueId, snapshot)
}

// This close to its end, the sign-in client renews a session before it answers.
const RENEWAL_MARGIN = 90_000

/** The saved sign-in, while the client would answer with that same one. The client waits for a lock first, which a browser can hold back until a finger lifts. */
async function currentSignIn() {
    const { readStoredAuthState, supabase } = await import('@/lib/supabase')
    const saved = readStoredAuthState().session
    if (saved?.expires_at && saved.expires_at * 1000 - Date.now() > RENEWAL_MARGIN && saved.user.id === sessionOwner()) return saved
    return (await supabase.auth.getSession()).data.session
}

export async function readLeagueVersion(leagueId: string, since = leagueVersionSnapshot(leagueId).version): Promise<LeagueVersionSnapshot> {
    const generation = sessionGeneration()
    const floor = normalizeLeagueVersion(since)
    const startAuthoritative = authoritative.get(leagueId) ?? '0'
    const session = await currentSignIn()
    const owner = sessionOwner()
    if (!session || generation !== sessionGeneration() || (owner && session.user.id !== owner)) throw new Error('Your account changed. Please retry.')
    const response = await fetch(`${API_URL}/version?league=${encodeURIComponent(leagueId)}&since=${floor}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
    })
    const data: unknown = await response.json()
    if (generation !== sessionGeneration()) throw new Error('Your account changed. Please retry.')
    if (!response.ok) throw new Error('Could not read the league version')
    if (!data || typeof data !== 'object' || !('version' in data)) return applyLeagueVersion(leagueId, data)
    const version = normalizeLeagueVersion((data as { version: unknown }).version)
    const current = leagueVersionSnapshot(leagueId)
    const advanced = compareLeagueVersions(authoritative.get(leagueId) ?? '0', startAuthoritative) > 0
    if (advanced && compareLeagueVersions(version, current.version) <= 0) return current
    if (compareLeagueVersions(version, current.version) < 0 || compareLeagueVersions(version, floor) < 0) {
        const state = cursorState(leagueId)
        if (state.lower !== null && compareLeagueVersions(version, state.lower) >= 0) return resetLeagueVersion(leagueId, version)
        state.lower = version
        if (compareLeagueVersions(version, floor) < 0) {
            const applied = applyLeagueVersion(leagueId, { version: floor, changes: [] })
            cursorState(leagueId).lower = version
            return applied
        }
        return current
    }
    const applied = applyLeagueVersion(leagueId, data)
    const state = tracking.get(leagueId)
    if (state) {
        state.seeded = null
        state.lower = null
    }
    return applied.needsVerification ? { version: applied.version, changes: applied.changes } : applied
}

export function subscribeLeagueVersion(leagueId: string, listener: (snapshot: LeagueVersionSnapshot) => void, replayVersion = false): () => void {
    let group = listeners.get(leagueId)
    if (!group) { group = new Set(); listeners.set(leagueId, group) }
    group.add(listener)
    if (!stops.has(leagueId)) {
        stops.set(leagueId, listenForLeagueChanges(leagueId, change => {
            if (change.topic === 'version' && change.version && change.changes) {
                applyLeagueVersion(leagueId, { version: change.version, changes: change.changes })
            }
        }, replayVersion))
    }
    return () => {
        group.delete(listener)
        if (!group.size && listeners.get(leagueId) === group) {
            listeners.delete(leagueId)
            stops.get(leagueId)?.()
            stops.delete(leagueId)
        }
    }
}

onSessionCachesCleared(() => {
    if (versionGeneration === sessionGeneration()) {
        for (const state of tracking.values()) state.lower = null
        for (const [leagueId, previous] of snapshots) {
            const snapshot: LeagueVersionSnapshot = { version: previous.version, changes: [{
                version: previous.version, topic: 'catchup', scope: {}, created_at: new Date().toISOString(),
            }] }
            snapshots.set(leagueId, snapshot)
            for (const listener of listeners.get(leagueId) ?? []) listener(snapshot)
        }
        return
    }
    versionGeneration = sessionGeneration()
    for (const stop of stops.values()) stop()
    stops.clear()
    listeners.clear()
    snapshots.clear()
    tracking.clear()
    authoritative.clear()
})
