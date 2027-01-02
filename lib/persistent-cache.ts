import { clearSessionCaches, sessionOwner } from '@/lib/session-cache-registry'

type CacheEnvelope<T> = {
    version: 1
    savedAt: number
    value: T
}

const CACHE_PREFIX = 'pancake:'
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000
const MAX_CACHE_ENTRIES = 64
// In UTF-16 units, as storage quotas count. With the screen copies' own cap this leaves room for sign-in and queued edits.
const MAX_CACHE_CHARS = 1.5 * 1024 * 1024
const SCREEN_VIEW_PREFIX = 'pancake:screen-view:'
const SELECTED_LEAGUE_PREFIX = 'pancake:selected-league:v1:'
const MEMBERSHIP_PREFIX = 'pancake:league-memberships:v1:'
const MEMBERSHIP_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const isStartupKey = (key: string) => key.startsWith(SELECTED_LEAGUE_PREFIX) || key.startsWith(MEMBERSHIP_PREFIX)
const maxAgeForKey = (key: string) => key.startsWith(SELECTED_LEAGUE_PREFIX) ? Infinity
    : key.startsWith(MEMBERSHIP_PREFIX) ? MEMBERSHIP_MAX_AGE_MS : DEFAULT_MAX_AGE_MS
const PREFIX_LIMITS = [
    ['pancake:player-search:', 12],
    ['pancake:dynasty-forecast-snapshot:', 16],
    ['pancake:dynasty-forecast-latest:', 8],
    ['pancake:dynasty-analyzer-snapshot:', 4],
    ['pancake:dynasty-analyzer-scope:', 4],
    ['pancake:lineup-screen:', 4],
] as const
const MUTATION_PREFIX = 'pancake:offline-mutation'
const PRUNE_EXCLUDED_PREFIXES = [
    MUTATION_PREFIX,
    'pancake:screen-view:',
    'pancake:screen-context:',
    'pancake:editor-draft:',
    'pancake:trade-composer-draft',
    'pancake:theme',
] as const

const memoryCache = new Map<string, CacheEnvelope<unknown>>()
let parsedStorageCache = new WeakMap<Storage, Map<string, { raw: string; envelope: CacheEnvelope<unknown> }>>()

function storageParsedMap(storage: Storage): Map<string, { raw: string; envelope: CacheEnvelope<unknown> }> {
    let map = parsedStorageCache.get(storage)
    if (!map) {
        map = new Map()
        parsedStorageCache.set(storage, map)
    }
    return map
}

function localStorageForCache(): Storage | null {
    if (typeof window === 'undefined') return null
    try {
        return window.localStorage
    } catch {
        return null
    }
}

function isFresh(savedAt: number, maxAgeMs: number): boolean {
    return Number.isFinite(savedAt) && Date.now() - savedAt <= maxAgeMs
}

function removeStorageKey(storage: Storage | null, key: string): void {
    memoryCache.delete(key)
    savedAtIndex.delete(key)
    sizeIndex.delete(key)
    if (!storage) return
    parsedStorageCache.get(storage)?.delete(key)
    try {
        storage.removeItem(key)
    } catch {
    }
}

function cacheKeys(storage: Storage, forPruning = false): string[] {
    const keys: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index)
        if (!key?.startsWith(CACHE_PREFIX)) continue
        if (forPruning && PRUNE_EXCLUDED_PREFIXES.some(prefix => key.startsWith(prefix))) continue
        keys.push(key)
    }
    return keys
}

const savedAtIndex = new Map<string, number>()
const sizeIndex = new Map<string, number>()

function storedSize(storage: Storage, key: string): number {
    let size = sizeIndex.get(key)
    if (size === undefined) {
        size = storage.getItem(key)?.length ?? 0
        sizeIndex.set(key, size)
    }
    return size
}

function envelopeSavedAt(storage: Storage, key: string): number {
    const indexed = savedAtIndex.get(key)
    if (indexed !== undefined) return indexed
    try {
        const parsed = JSON.parse(storage.getItem(key) ?? '') as Partial<CacheEnvelope<unknown>>
        const savedAt = typeof parsed.savedAt === 'number' ? parsed.savedAt : 0
        savedAtIndex.set(key, savedAt)
        return savedAt
    } catch {
        savedAtIndex.set(key, 0)
        return 0
    }
}

function pruneStorage(storage: Storage, writtenKey?: string): void {
    const byOldest = (a: string, b: string) => envelopeSavedAt(storage, a) - envelopeSavedAt(storage, b)
    const keys = cacheKeys(storage, true)
    const removed = new Set<string>()
    for (const [prefix, limit] of PREFIX_LIMITS) {
        if (writtenKey && !writtenKey.startsWith(prefix)) continue
        const matching: string[] = []
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i]
            if (k.startsWith(prefix)) matching.push(k)
        }
        if (matching.length > limit) {
            matching.sort(byOldest)
            const excess = matching.length - limit
            for (let i = 0; i < excess; i++) {
                removeStorageKey(storage, matching[i])
                removed.add(matching[i])
            }
        }
    }
    const remaining: string[] = []
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i]
        if (!removed.has(k) && !isStartupKey(k)) remaining.push(k)
    }
    remaining.sort(byOldest)
    let count = remaining.length
    let chars = remaining.reduce((total, key) => total + storedSize(storage, key), 0)
    for (const key of remaining) {
        if (count <= MAX_CACHE_ENTRIES && chars <= MAX_CACHE_CHARS) break
        if (key === writtenKey) continue
        count -= 1
        chars -= storedSize(storage, key)
        removeStorageKey(storage, key)
    }
}

// Copies that a later read can fetch again, in the order to give them up: this cache's oldest, then screen copies.
function evictable(storage: Storage, writtenKey: string): string[] {
    const byOldest = (a: string, b: string) => envelopeSavedAt(storage, a) - envelopeSavedAt(storage, b)
    const own = cacheKeys(storage, true).filter(key => key !== writtenKey && !isStartupKey(key)).sort(byOldest)
    return own.concat(cacheKeys(storage).filter(key => key.startsWith(SCREEN_VIEW_PREFIX)).sort(byOldest))
}

function pruneMemoryCache(): void {
    const sorted = [...memoryCache.entries()].sort((a, b) => a[1].savedAt - b[1].savedAt)
    for (const [prefix, limit] of PREFIX_LIMITS) {
        const matching = sorted.filter(([key]) => key.startsWith(prefix))
        for (const [key] of matching.slice(0, Math.max(0, matching.length - limit))) memoryCache.delete(key)
    }
    const remaining = [...memoryCache.entries()].filter(([key]) => !isStartupKey(key)).sort((a, b) => a[1].savedAt - b[1].savedAt)
    for (const [key] of remaining.slice(0, Math.max(0, remaining.length - MAX_CACHE_ENTRIES))) {
        memoryCache.delete(key)
    }
}

export function readPersistentCache<T>(key: string): T | null {
    const cached = memoryCache.get(key) as CacheEnvelope<T> | undefined
    if (cached) {
        if (cached.version === 1 && isFresh(cached.savedAt, maxAgeForKey(key))) return cached.value
        memoryCache.delete(key)
    }
    const storage = localStorageForCache()
    if (!storage) return null

    try {
        const raw = storage.getItem(key)
        if (!raw) return null
        const parsedMap = storageParsedMap(storage)
        const cachedParsed = parsedMap.get(key)
        let parsed: CacheEnvelope<T>
        if (cachedParsed && cachedParsed.raw === raw) {
            parsed = cachedParsed.envelope as CacheEnvelope<T>
        } else {
            parsed = JSON.parse(raw) as CacheEnvelope<T>
            parsedMap.set(key, { raw, envelope: parsed })
        }
        if (parsed.version === 1 && isFresh(parsed.savedAt, maxAgeForKey(key))) return parsed.value
        removeStorageKey(storage, key)
        return null
    } catch {
        removeStorageKey(storage, key)
        return null
    }
}

export function writePersistentCache<T>(key: string, value: T): void {

    if (sessionOwner() === null) return
    const envelope: CacheEnvelope<T> = { version: 1, savedAt: Date.now(), value }
    const storage = localStorageForCache()
    if (!storage) {
        memoryCache.set(key, envelope)
        pruneMemoryCache()
        return
    }

    const serialized = JSON.stringify(envelope)
    let candidates: string[] | undefined
    for (;;) {
        try {
            storage.setItem(key, serialized)
            break
        } catch {
            let next: string | undefined
            try {
                candidates ??= evictable(storage, key)
                next = candidates.shift()
            } catch {}
            if (next === undefined) {
                removeStorageKey(storage, key)
                memoryCache.set(key, envelope)
                pruneMemoryCache()
                return
            }
            removeStorageKey(storage, next)
        }
    }
    memoryCache.delete(key)
    savedAtIndex.set(key, envelope.savedAt)
    sizeIndex.set(key, serialized.length)
    storageParsedMap(storage).set(key, { raw: serialized, envelope })
    try { pruneStorage(storage, key) } catch {}
}

export function removePersistentCache(key: string): void {
    const storage = localStorageForCache()
    removeStorageKey(storage, key)
}

export function clearPersistentCaches({ preservePending = false } = {}): void {
    memoryCache.clear()
    parsedStorageCache = new WeakMap()
    savedAtIndex.clear()
    sizeIndex.clear()
    const storage = localStorageForCache()
    try {
        if (storage) for (const key of cacheKeys(storage)) {
            if (preservePending && key.startsWith(MUTATION_PREFIX)) continue
            storage.removeItem(key)
        }
    } catch {
    }
    clearSessionCaches(!preservePending, preservePending ? 'renewal' : 'reset')
}
