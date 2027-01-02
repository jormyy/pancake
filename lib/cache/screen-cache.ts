import { rememberLeagueTimezone } from '@/lib/league-timezones'
import { onSessionCachesCleared, sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { compareLeagueVersions, leagueVersionSnapshot, readLeagueVersion, seedLeagueVersion, subscribeLeagueVersion, type LeagueVersionSnapshot } from '@/lib/league-version'
import { API_URL } from '@/lib/shared/api-url'
import { mergePlayerPage, playerPageOffset, type PlayerPages } from '@/lib/cache/player-pages'
import { leagueVersionsConnected } from '@/lib/league-changes'
import { observeServerDate } from '@/lib/server-clock'
import { prepareHomeRead, homeVersionAffects, homeForecastOnly, mergeHomeForecast, homeScoresOnly, mergeHomeScores } from '@pancake/core'

export type ScreenName = 'home' | 'roster' | 'players' | 'player' | 'trades' | 'trade-block' | 'trade-details' | 'trade-analysis' | 'league' | 'league-schedule' | 'standings' | 'activity' | 'picks' | 'settings' | 'lineup' | 'claim-editor' | 'draft-rooms' | 'draft-room' | 'profile'
export type ScreenScope = { accountId: string; leagueId?: string | null; memberId?: string | null; seasonId?: string | null; screen: ScreenName; params?: Record<string, unknown> }
export type ViewContext = {
    league?: { timezone?: string | null; trade_veto_mode?: import('@/types/app').TradeVetoMode }
    member?: { role?: string }
    pendingIncomingCount?: number
    pendingIncomingExpiries?: string[] | null
    tradeCountAt?: string
    leagueId: string
    memberId: string
    seasonId: string | null
    seasonYear: number
    weekNumber: number | null
    today: string
    version: number | string | null
    stale: boolean
}
export type ScreenEnvelope<T> = { schema: 1 | 2; scope: ScreenScope; lookupScope?: ScreenScope; version: string; savedAt: number; value: T; dirty: boolean }
const prefix = 'pancake:screen-view:v1:'
const contextPrefix = 'pancake:screen-context:v1:'
const maxBytes = 3 * 1024 * 1024
const maxEntries = 48
const entries = new Map<string, ScreenEnvelope<unknown>>()
const latestContextByScope = new Map<string, { savedAt: number; context: ViewContext }>()
const pending = new Map<string, Promise<unknown>>()
type ReadToken = { generation: number; epoch: number; version?: string; overtaken?: unknown }
const readTokens = new Map<string, ReadToken>()
const checks = new Map<string, Promise<LeagueVersionSnapshot>>()
const verifiedAt = new Map<string, number>()
const listeners = new Map<string, Set<() => void>>()
const leagueStops = new Map<string, { count: number; stop: () => void }>()
const contextListeners = new Set<() => void>()
const revisions = new Map<string, number>()
// A Home whose only missing changes are forecasts or scores can read that section alone. Each key keeps the league
// version those changes lead to: past it, the saved lineup may be older than the section, so Home is read in full.
const forecastReads = new Map<string, string>()
const scoreReads = new Map<string, string>()
// Tracks Home entries dirtied only by a realtime score/game/stat hint so an immediately following score-only version keeps section='scores'.
const scoreHintDirty = new Set<string>()
const entryBytes = new Map<string, number>()
const scopeKeyByLookup = new Map<string, string>()
const lookupByScopeKey = new Map<string, string>()
let totalBytes = 0
let restoredStorage: Storage | null = null
let restoredStorageLength = -1
let fullyRestored = false
let epoch = 0
let streamGeneration = sessionGeneration()

const viewRpcs: Record<ScreenName, string> = {
    home: 'view_home', roster: 'view_roster', players: 'view_players', player: 'view_player',
    trades: 'view_trades', 'trade-block': 'view_trade_block', 'trade-details': 'view_trade_details',
    'trade-analysis': 'view_trade_analysis', league: 'view_league', 'league-schedule': 'view_league_schedule',
    standings: 'view_standings', activity: 'view_activity', picks: 'view_picks', settings: 'view_settings',
    lineup: 'view_lineup', 'claim-editor': 'view_claim_editor', 'draft-rooms': 'view_draft_rooms',
    'draft-room': 'view_draft_room', profile: 'view_profile',
}

const postgrestBase = (() => {
    const configured = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim()
    if (configured) return configured.replace(/\/+$/, '')
    const match = /^(.*?)\/functions\/v1\/api\/?$/.exec(API_URL)
    return match ? match[1].replace(/\/+$/, '') : null
})()

const publicKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? ''

type ViewAuth = { token: string; userId: string }

type StoredViewAuth = { status?: string; session?: { access_token: string; expires_at?: number; user: { id: string } } | null }

async function readAccessToken(): Promise<ViewAuth | null> {
    const auth = await import('@/lib/supabase')
    let stored: StoredViewAuth | null = null
    try {
        const read = auth.readStoredAuthState
        if (typeof read === 'function') stored = read() as StoredViewAuth
    } catch {}
    const storedSession = stored?.status === 'valid' ? stored.session : null
    if (storedSession && (storedSession.expires_at ?? 0) * 1000 - Date.now() > 60_000) return { token: storedSession.access_token, userId: storedSession.user.id }
    const { data: { session } } = await auth.supabase.auth.getSession()
    return session ? { token: session.access_token, userId: session.user.id } : null
}

async function readView<T>(scope: ScreenScope, params: Record<string, unknown>, token: string): Promise<T> {
    const estimate = scope.screen === 'trade-analysis' && params.items && !params.tradeId
    if (postgrestBase && !estimate) {
        const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' }
        if (publicKey) headers.apikey = publicKey
        const sentAt = Date.now()
        const response = await fetch(`${postgrestBase}/rest/v1/rpc/${viewRpcs[scope.screen]}`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                p_league_id: scope.leagueId ?? null,
                p_member_id: scope.memberId ?? null,
                p_params: scope.screen === 'home' ? { ...params, compact: true } : params,
            }),
            cache: 'no-store',
            signal: AbortSignal.timeout(30_000),
        })
        observeServerDate(response.headers.get('date'), sentAt, Date.now())
        let body: unknown = null
        try { body = await response.json() } catch {
            // A connection lost partway through still has status 200. Saved as a view, that empty reply
            // would leave the screen blank, without Retry, until the league next changed.
            if (response.ok) throw new Error('Could not load this screen.')
        }
        if (!response.ok) {
            const failure = body as { message?: unknown; error?: unknown } | null
            const message = typeof failure?.message === 'string' && failure.message ? failure.message
                : typeof failure?.error === 'string' && failure.error ? failure.error : 'Could not load this screen.'
            throw new Error(message)
        }
        return body as T
    }
    const query = new URLSearchParams({ params: JSON.stringify(params) })
    if (scope.screen === 'home') query.set('compact', '1')
    if (scope.leagueId) query.set('leagueId', scope.leagueId)
    if (scope.memberId) query.set('memberId', scope.memberId)
    const sentAt = Date.now()
    const response = await fetch(`${API_URL}/views/${scope.screen}?${query}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
        signal: AbortSignal.timeout(30_000),
    })
    observeServerDate(response.headers.get('date'), sentAt, Date.now())
    const body = await response.json() as { ok?: boolean; view?: T; error?: string }
    if (!response.ok || body.ok !== true || body.view === undefined) throw new Error(body.error ?? 'Could not load this screen.')
    return body.view
}

function byteLength(text: string): number {
    let bytes = 0
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i)
        if (code < 0x80) bytes += 1
        else if (code < 0x800) bytes += 2
        else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1)
            if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; i += 1 }
            else bytes += 3
        } else bytes += 3
    }
    return bytes
}

function stringifyCanonical(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value)
    if (Array.isArray(value)) {
        let out = '['
        for (let i = 0; i < value.length; i++) {
            if (i > 0) out += ','
            const item = value[i]
            out += item === undefined ? 'null' : stringifyCanonical(item)
        }
        return out + ']'
    }
    const record = value as Record<string, unknown>
    const keys = Object.keys(record)
    if (keys.length === 0) return '{}'
    if (keys.length > 1) keys.sort()
    let out = '{'
    let first = true
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i]
        const v = record[k]
        if (v === undefined) continue
        if (!first) out += ','
        first = false
        out += JSON.stringify(k) + ':' + stringifyCanonical(v)
    }
    return out + '}'
}

function rawScopeKey(scope: ScreenScope, includeVersionClock: boolean): string {
    const accountId = JSON.stringify(scope.accountId)
    const leagueId = scope.leagueId == null ? 'null' : JSON.stringify(scope.leagueId)
    const memberId = scope.memberId == null ? 'null' : JSON.stringify(scope.memberId)
    const params = scope.params ? stringifyCanonical(scope.params) : '{}'
    const screen = JSON.stringify(scope.screen)
    const seasonId = scope.seasonId == null ? 'null' : JSON.stringify(scope.seasonId)
    if (includeVersionClock && scope.screen === 'home') {
        return `${prefix}{"accountId":${accountId},"leagueId":${leagueId},"memberId":${memberId},"params":${params},"screen":${screen},"seasonId":${seasonId},"versionClock":"league"}`
    }
    return `${prefix}{"accountId":${accountId},"leagueId":${leagueId},"memberId":${memberId},"params":${params},"screen":${screen},"seasonId":${seasonId}}`
}

export function screenCacheKey(scope: ScreenScope): string {
    return rawScopeKey(scope, true)
}

function storage(): Storage | null {
    try {
        const local = typeof window === 'undefined' ? null : window.localStorage
        // Memory hits skip storage entirely. Recheck completeness before any operation can skip on-disk siblings.
        if (fullyRestored && (local !== restoredStorage || local?.length !== restoredStorageLength)) fullyRestored = false
        return local
    } catch { return null }
}

function savedKeys(): string[] {
    const local = storage()
    if (!local) return []
    try { return Array.from({ length: local.length }, (_, index) => local.key(index)).filter((key): key is string => key?.startsWith(prefix) === true) } catch { return [] }
}

// A refused replacement leaves the previous value intact. A reload must not treat that old copy as current.
function persistScreenCopy(local: Storage, key: string, serialized: string): void {
    try { local.setItem(key, serialized) }
    catch { try { local.removeItem(key) } catch {} }
}

function setEntry(lookup: string, scopeKey: string, entry: ScreenEnvelope<unknown>, serializedLength: number): void {
    // An explicit season can reuse a v1 resolved key. Its former lookup must not later evict the new save.
    const displaced = lookupByScopeKey.get(scopeKey)
    if (displaced && displaced !== lookup) deleteEntry(displaced)
    const prevBytes = entryBytes.get(lookup)
    if (prevBytes !== undefined) totalBytes -= prevBytes
    const prevScopeKey = scopeKeyByLookup.get(lookup)
    if (prevScopeKey && prevScopeKey !== scopeKey && lookupByScopeKey.get(prevScopeKey) === lookup) {
        lookupByScopeKey.delete(prevScopeKey)
    }
    entries.delete(lookup)
    entries.set(lookup, entry)
    entryBytes.set(lookup, serializedLength)
    totalBytes += serializedLength
    scopeKeyByLookup.set(lookup, scopeKey)
    lookupByScopeKey.set(scopeKey, lookup)
}

// A read in flight still compares its revision, so that one stays until the read ends.
function forgetReadState(key: string): void {
    forecastReads.delete(key); scoreReads.delete(key); scoreHintDirty.delete(key)
    if (!pending.has(key)) revisions.delete(key)
}

function deleteEntry(lookup: string): void {
    const prevBytes = entryBytes.get(lookup)
    if (prevBytes !== undefined) {
        totalBytes -= prevBytes
        entryBytes.delete(lookup)
    }
    forgetReadState(lookup)
    const prevScopeKey = scopeKeyByLookup.get(lookup)
    if (prevScopeKey) {
        scopeKeyByLookup.delete(lookup)
        if (lookupByScopeKey.get(prevScopeKey) === lookup) lookupByScopeKey.delete(prevScopeKey)
    }
    entries.delete(lookup)
}

function restoreSingleKey(local: Storage, key: string): void {
    if (lookupByScopeKey.has(key)) return
    try {
        const raw = local.getItem(key)
        if (!raw) return
        const entry = JSON.parse(raw) as ScreenEnvelope<unknown>
        if (!entry.scope?.accountId || !/^\d+$/.test(entry.version) || !Number.isFinite(entry.savedAt)
            // Earlier versions saved a reply that was cut off as an empty view.
            || entry.value == null) { local.removeItem(key); return }
        const lookup = screenCacheKey(entry.lookupScope ? { ...entry.scope, seasonId: entry.lookupScope.seasonId } : entry.scope)
        const legacy = entry.schema === 1 && (key === screenCacheKey(entry.scope)
            || entry.scope.screen === 'home' && key === rawScopeKey(entry.scope, false))
        if (!legacy && (entry.schema !== 2 || key !== lookup)) { local.removeItem(key); return }
        // Any v1 envelope could inherit a season refresh counter, even from a different screen.
        if (legacy) {
            entry.version = '0'
            entry.dirty = true
        }
        const existing = entries.get(lookup)
        if (!existing || existing.savedAt < entry.savedAt) {
            setEntry(lookup, key, entry, byteLength(raw))
        }
    } catch { try { local.removeItem(key) } catch {} }
}

function restoreLookup(local: Storage, scope: ScreenScope, key: string): void {
    restoreSingleKey(local, key)
    if (!entries.has(key) && scope.screen === 'home') restoreSingleKey(local, rawScopeKey(scope, false))
}

// With `matches`, loads only those saved copies; the rest stay on disk until a screen asks for them.
function restore(matches?: (key: string) => boolean): void {
    const local = storage()
    if (!local || fullyRestored) return
    for (const key of savedKeys()) if (!matches || matches(key)) restoreSingleKey(local, key)
    if (matches) return
    restoredStorage = local
    restoredStorageLength = local.length
    fullyRestored = true
}

export function cachedScreenView<T>(scope: ScreenScope): ScreenEnvelope<T> | undefined {
    const key = screenCacheKey(scope)
    const hit = entries.get(key)
    if (hit) return hit as ScreenEnvelope<T>
    const local = storage()
    if (!local) return undefined
    restoreLookup(local, scope, key)
    const direct = entries.get(key)
    if (direct) return direct as ScreenEnvelope<T>
    if (!fullyRestored) {
        // Old saves used the resolved season, which may not be known until the first response.
        const len = local.length
        const screenToken = `"screen":${JSON.stringify(scope.screen)}`
        const accountToken = `"accountId":${JSON.stringify(scope.accountId)}`
        for (let i = 0; i < len; i++) {
            const candidate = local.key(i)
            if (candidate && candidate.startsWith(prefix) && candidate.includes(screenToken) && candidate.includes(accountToken)) {
                restoreSingleKey(local, candidate)
            }
        }
    }
    return entries.get(key) as ScreenEnvelope<T> | undefined
}

// A miss in cachedScreenView has already restored this screen's saved siblings. Keep the prior key
// separate: action inputs, version checks and partial responses must only see the requested day.
export function previousScreenDay<T>(scope: ScreenScope): ScreenEnvelope<T> | undefined {
    const { accountId, leagueId, memberId, screen, params } = scope
    if (!leagueId || !memberId || accountId !== sessionOwner() || typeof params?.date !== 'string') return
    const mainTab = (screen === 'home' || screen === 'roster') && Object.keys(params).length === 1
    if (!mainTab && !(screen === 'league' && params.tab === 'results')) return
    const latest = latestScreenContext(accountId, leagueId)
    if (!latest?.seasonId || latest.memberId !== memberId || latest.leagueId !== leagueId) return
    let best: ScreenEnvelope<unknown> | undefined
    let newest = ''
    for (const [key, entry] of entries) {
        if (entry.scope.screen !== screen || entry.scope.seasonId !== latest.seasonId) continue
        const date = entry.scope.params?.date
        if (typeof date !== 'string' || date <= newest || date >= params.date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
        if (key !== screenCacheKey({ ...scope, params: { ...params, date } })) continue
        const view = entry.value as { context?: ViewContext; selectedDate?: string } | null
        const context = view?.context
        if (context?.today !== date || context.leagueId !== leagueId || context.memberId !== memberId || context.seasonId !== latest.seasonId) continue
        if (screen === 'home' && view?.selectedDate !== date) continue
        best = entry
        newest = date
    }
    return best as ScreenEnvelope<T> | undefined
}

function publish(key: string): void {
    for (const listener of listeners.get(key) ?? []) listener()
}

// A query may contain quotes. Match the encoded string so disk-only pages need no payload hydration.
function historySearch(key: string): string | undefined {
    if (!key.includes('"screen":"trades"') || !key.includes('"tab":"history"')) return
    return /"search":("(?:[^"\\]|\\.)+")/.exec(key)?.[1]
}

type ScreenCopy = { key: string; savedAt: number; bytes: number }

function evictionOrder(items: ScreenCopy[]): ScreenCopy[] {
    const oldest = items.sort((a, b) => a.savedAt - b.savedAt)
    // The latest search is on screen or behind Back. Every page of it ages like any other screen.
    const searches = oldest.map(item => historySearch(item.key))
    const latest = searches.findLast(Boolean)
    const superseded: ScreenCopy[] = []
    const regular: ScreenCopy[] = []
    const viewed: ScreenCopy[] = []
    oldest.forEach((item, index) => {
        const search = searches[index]
        if (listeners.has(lookupByScopeKey.get(item.key) ?? item.key)) viewed.push(item)
        else if (search !== undefined && search !== latest) superseded.push(item)
        else regular.push(item)
    })
    return superseded.concat(regular, viewed)
}

function trimScreenCopies(local: Storage | null): void {
    // Count a hot view once even when its write failed. Only disk-only siblings need a storage read.
    const cold = local && !fullyRestored ? savedKeys().filter(key => !lookupByScopeKey.has(key)) : []
    if (cold.length + entries.size <= maxEntries && totalBytes <= maxBytes) {
        // Each UTF-16 code unit needs at most three UTF-8 bytes. Skip scanning large strings when they must fit.
        let upperBound = totalBytes
        if (local) for (const key of cold) {
            upperBound += (local.getItem(key)?.length ?? 0) * 3
            if (upperBound > maxBytes) break
        }
        if (upperBound <= maxBytes) return
    }
    let bytes = totalBytes
    const items: ScreenCopy[] = []
    if (local) for (const key of cold) {
        const raw = local.getItem(key)
        if (!raw) continue
        const size = byteLength(raw)
        bytes += size
        items.push({ key, savedAt: extractSavedAt(raw), bytes: size })
    }
    if (items.length + entries.size <= maxEntries && bytes <= maxBytes) return
    for (const [lookup, entry] of entries) {
        items.push({ key: scopeKeyByLookup.get(lookup)!, savedAt: entry.savedAt, bytes: entryBytes.get(lookup)! })
    }
    let count = items.length
    for (const item of evictionOrder(items)) {
        if (count <= maxEntries && bytes <= maxBytes) break
        const lookup = lookupByScopeKey.get(item.key)
        if (lookup) deleteEntry(lookup)
        else forgetReadState(item.key)
        try { local?.removeItem(item.key) } catch {}
        count--
        bytes -= item.bytes
    }
}

function extractSavedAt(raw: string): number {
    const idx = raw.lastIndexOf('"savedAt":')
    if (idx === -1) return 0
    const start = idx + 10
    let end = start
    while (end < raw.length) {
        const c = raw.charCodeAt(end)
        if (c < 48 || c > 57) break
        end++
    }
    return end > start ? Number(raw.slice(start, end)) : 0
}

function extractVersion(raw: string): string | undefined {
    const savedAtField = ',"savedAt":'
    const versionField = ',"version":"'
    let savedAtEnd = -1
    if (raw.endsWith(',"dirty":false}')) savedAtEnd = raw.length - 15
    else if (raw.endsWith(',"dirty":true}')) savedAtEnd = raw.length - 14
    if (savedAtEnd !== -1) {
        let savedAtStart = savedAtEnd
        while (savedAtStart > 0) {
            const c = raw.charCodeAt(savedAtStart - 1)
            if (c < 48 || c > 57) break
            savedAtStart--
        }
        if (savedAtStart < savedAtEnd && savedAtStart >= savedAtField.length + 1
            && raw.slice(savedAtStart - savedAtField.length, savedAtStart) === savedAtField
            && raw.charCodeAt(savedAtStart - savedAtField.length - 1) === 34) {
            const digitsEnd = savedAtStart - savedAtField.length - 1
            let digitsStart = digitsEnd
            while (digitsStart > 0) {
                const c = raw.charCodeAt(digitsStart - 1)
                if (c < 48 || c > 57) break
                digitsStart--
            }
            if (digitsStart < digitsEnd && digitsStart >= versionField.length
                && raw.slice(digitsStart - versionField.length, digitsStart) === versionField) {
                return raw.slice(digitsStart, digitsEnd)
            }
        }
    }
    try {
        const parsed = JSON.parse(raw) as ScreenEnvelope<unknown>
        return typeof parsed.version === 'string' && /^\d+$/.test(parsed.version) ? parsed.version : undefined
    } catch { return undefined }
}

function rawIsClean(raw: string): boolean {
    if (raw.startsWith('{"schema":2,') && raw.endsWith(',"dirty":false}')) return true
    if (raw.startsWith('{"schema":1,') || raw.endsWith(',"dirty":true}')) return false
    try {
        const parsed = JSON.parse(raw) as ScreenEnvelope<unknown>
        return parsed.schema === 2 && parsed.dirty === false
    } catch { return false }
}

function invalidateOlderLeagueEntries(leagueId: string, version: string, exceptKey: string): void {
    const local = storage()
    for (const [key, entry] of entries) {
        if (key === exceptKey || entry.scope.leagueId !== leagueId || entry.dirty) continue
        if (!/^\d+$/.test(entry.version) || compareLeagueVersions(entry.version, version) >= 0) continue
        forecastReads.delete(key); scoreReads.delete(key); scoreHintDirty.delete(key)
        entry.dirty = true
        revisions.set(key, (revisions.get(key) ?? 0) + 1)
        persistEntryDirty(local, key, entry)
        publish(key)
    }
    if (fullyRestored || !local) return
    const leagueToken = `"leagueId":${JSON.stringify(leagueId)}`
    for (const key of savedKeys()) {
        if (key === exceptKey || lookupByScopeKey.has(key) || !key.includes(leagueToken)) continue
        try {
            const raw = local.getItem(key)
            if (!raw || !rawIsClean(raw)) continue
            const stored = extractVersion(raw)
            if (!stored || compareLeagueVersions(stored, version) >= 0) continue
            if (raw.endsWith(',"dirty":false}')) persistScreenCopy(local, key, raw.slice(0, -6) + 'true}')
            else {
                const parsed = JSON.parse(raw) as ScreenEnvelope<unknown>
                if (parsed && parsed.schema === 2 && !parsed.dirty) { parsed.dirty = true; persistScreenCopy(local, key, JSON.stringify(parsed)) }
            }
        } catch { continue }
        forecastReads.delete(key); scoreReads.delete(key); scoreHintDirty.delete(key)
        revisions.set(key, (revisions.get(key) ?? 0) + 1)
        publish(key)
    }
}

function minimumCleanVersion(leagueId: string): string | undefined {
    let minimum: string | undefined
    const consider = (version: string | undefined) => {
        if (!version || !/^\d+$/.test(version)) return
        if (minimum === undefined || compareLeagueVersions(version, minimum) < 0) minimum = version
    }
    for (const entry of entries.values()) {
        if (entry.scope.leagueId !== leagueId || entry.dirty) continue
        consider(entry.version)
    }
    const local = storage()
    if (fullyRestored || !local) return minimum
    const leagueToken = `"leagueId":${JSON.stringify(leagueId)}`
    for (let i = 0; i < local.length; i++) {
        const key = local.key(i)
        if (!key || !key.startsWith(prefix) || lookupByScopeKey.has(key) || !key.includes(leagueToken)) continue
        try {
            const raw = local.getItem(key)
            if (!raw || !rawIsClean(raw)) continue
            consider(extractVersion(raw))
        } catch {}
    }
    return minimum
}

export function saveScreenView<T>(scope: ScreenScope, value: T, version: string, replace = false): void {
    const local = storage()
    const key = screenCacheKey(scope)
    if (!entries.has(key) && local) restoreLookup(local, scope, key)
    const previous = entries.get(key)
    forecastReads.delete(key); scoreReads.delete(key); scoreHintDirty.delete(key)
    const partial = !replace && scope.screen === 'players' && typeof scope.params?.limit === 'number' && !scope.params.offset && previous
        && playerPageOffset(previous.value as PlayerPages) > playerPageOffset(value as PlayerPages)
    if (partial) value = mergePlayerPage(previous.value as PlayerPages, value as PlayerPages, 0) as T
    const context = value && typeof value === 'object' && 'context' in value ? value.context as ViewContext | null : null
    if (context?.leagueId && context.league) rememberLeagueTimezone(context.leagueId, context.league.timezone)
    const resolvedScope = context?.seasonId ? { ...scope, seasonId: context.seasonId } : scope
    const savedAt = Date.now()
    const entry: ScreenEnvelope<T> = { schema: 2, scope: resolvedScope, lookupScope: scope, value, version, savedAt, dirty: Boolean(partial || !replace && scope.screen === 'players' && previous?.dirty) }
    const serialized = JSON.stringify(entry)
    const serializedBytes = byteLength(serialized)
    if (context && scope.leagueId) {
        const ctxKey = `${contextPrefix}${scope.accountId}:${scope.leagueId}`
        // Different screens share the badges. HTTP completion order is not database snapshot order.
        const previousContext = latestContextByScope.get(ctxKey)?.context
        const skipped = scope.params?.skipTradeCount || scope.params?.skipShared || scope.params?.statsOnly
        const older = previousContext?.tradeCountAt && context.tradeCountAt &&
            Date.parse(previousContext.tradeCountAt) > Date.parse(context.tradeCountAt)
        const ctxRecord = { savedAt, context: previousContext && (skipped || older) ? previousContext : context }
        latestContextByScope.set(ctxKey, ctxRecord)
        if (local) persistScreenCopy(local, ctxKey, JSON.stringify(ctxRecord))
    }
    // Persist under the request key so restoring a season-resolved view needs only one lookup.
    const previousScopeKey = scopeKeyByLookup.get(key)
    if (previousScopeKey && previousScopeKey !== key) { try { local?.removeItem(previousScopeKey) } catch {} }
    if (serializedBytes > maxBytes) {
        deleteEntry(key)
        try { local?.removeItem(key) } catch {}
    } else {
        setEntry(key, key, entry, serializedBytes)
        if (local) persistScreenCopy(local, key, serialized)
    }
    try {
        if (local && scope.screen === 'home') for (const item of [scope, resolvedScope, previous?.scope]) {
            if (!item) continue
            const legacyKey = rawScopeKey(item, false)
            if (legacyKey !== key) local.removeItem(legacyKey)
        }
    } catch {}
    trimScreenCopies(local)
    if (fullyRestored && local) restoredStorageLength = local.length
    publish(key)
    for (const listener of contextListeners) listener()
}

// A screen that shows picks lists 'draft': setting or reseeding a league's draft order changes only draft rows, and
// a pick's label then switches from its projected slot to its real one.
const dependencies: Record<ScreenName, string[]> = {
    home: ['roster', 'lineup', 'score', 'stat', 'player_stats', 'game', 'resources', 'inventory', 'announcement', 'forecast', 'settings', 'member', 'season'],
    roster: ['roster', 'lineup', 'inventory', 'resources', 'settings', 'member', 'season', 'trade', 'claim', 'draft'],
    players: ['roster', 'inventory', 'resources', 'score', 'stat', 'player_stats', 'game', 'settings', 'member', 'season', 'claim'],
    player: ['roster', 'inventory', 'resources', 'stat', 'player_stats', 'game', 'settings', 'member', 'season', 'trade', 'claim'],
    trades: ['trade', 'roster', 'inventory', 'resources', 'member', 'settings', 'season', 'draft'],
    'trade-block': ['trade', 'roster', 'inventory', 'resources', 'member', 'season', 'draft'],
    'trade-details': ['trade', 'roster', 'inventory', 'resources', 'member', 'settings', 'season', 'draft'],
    'trade-analysis': ['trade', 'resources', 'roster', 'inventory', 'settings', 'member', 'season', 'draft'],
    league: ['score', 'roster', 'inventory', 'resources', 'member', 'settings', 'season', 'draft', 'activity', 'announcement'],
    'league-schedule': ['score', 'member', 'settings', 'season'],
    standings: ['score', 'member', 'season'], activity: ['activity', 'roster', 'inventory', 'trade', 'announcement', 'member', 'draft'],
    picks: ['inventory', 'trade', 'draft', 'member', 'season'], settings: ['settings', 'inventory', 'member', 'season'],
    lineup: ['trade', 'claim', 'inventory', 'lineup', 'roster', 'game', 'stat', 'settings', 'member', 'resources', 'season'],
    'claim-editor': ['trade', 'roster', 'inventory', 'claim', 'member', 'settings', 'season'],
    'draft-rooms': ['draft', 'member', 'settings', 'season'], 'draft-room': ['draft', 'roster', 'inventory', 'member', 'settings', 'season'],
    profile: ['profile'],
}

const KNOWN_TOPICS = new Set([...Object.values(dependencies).flat(), 'members', 'players', 'projections', 'claims'])
const DEPENDENCY_SETS: Record<ScreenName, Set<string>> = Object.fromEntries(
    Object.entries(dependencies).map(([k, v]) => [k, new Set(v)])
) as Record<ScreenName, Set<string>>
const PLAYERS_IGNORED_TABLES = new Set(['standings_current', 'matchup_totals', 'matchup_forecasts', 'trade_value_cache'])

function screenAffected(scope: ScreenScope, snapshot: LeagueVersionSnapshot, previous: string, value?: unknown): boolean {
    if (compareLeagueVersions(snapshot.version, previous) <= 0) return false
    const changes = snapshot.changes.filter(change => compareLeagueVersions(change.version, previous) > 0)
    if (!changes.length || BigInt(changes[0].version) > BigInt(previous) + 1n) return true
    const screenDeps = DEPENDENCY_SETS[scope.screen]
    return changes.some(change => {
        if (scope.screen === 'home') {
            const view = value as { context?: ViewContext; selectedDate?: string; matchup?: { id?: string; myMemberId?: string; opponentMemberId?: string; roundStartWeek?: number; roundEndWeek?: number } } | undefined
            return homeVersionAffects(change, { matchupId: view?.matchup?.id, seasonId: view?.context?.seasonId, date: view?.selectedDate,
                week: view?.context?.weekNumber ?? undefined, roundStartWeek: view?.matchup?.roundStartWeek, roundEndWeek: view?.matchup?.roundEndWeek,
                memberIds: [view?.matchup?.myMemberId, view?.matchup?.opponentMemberId].filter((id): id is string => Boolean(id)) })
        }
        if (change.topic === 'catchup') return true
        const rawTopics = Array.isArray(change.scope.topics) ? change.scope.topics : [change.topic]
        let affects = false
        for (let i = 0; i < rawTopics.length; i++) {
            const raw = rawTopics[i]
            const topic = raw === 'members' ? 'member' : raw === 'players' ? 'resources' : raw === 'projections' ? 'resources' : raw === 'claims' ? 'inventory' : raw
            if (typeof topic !== 'string' || !KNOWN_TOPICS.has(topic)) return true
            if (screenDeps.has(topic)) affects = true
        }
        const tables = change.scope.tables
        if (scope.screen === 'players' && Array.isArray(tables) && tables.length > 0
            && tables.every(table => typeof table === 'string' && PLAYERS_IGNORED_TABLES.has(table))) return false
        return affects
    })
}

function persistEntryDirty(local: Storage | null, lookup: string, entry: ScreenEnvelope<unknown>): void {
    if (!local) return
    persistEntry(local, lookup, entry)
}

function persistEntry(local: Storage, lookup: string, entry: ScreenEnvelope<unknown>): void {
    const scopeKey = scopeKeyByLookup.get(lookup) ?? screenCacheKey(entry.scope)
    try { persistScreenCopy(local, scopeKey, JSON.stringify(entry)) } catch {}
}

// A reset moves the version back, so no later comparison would catch a saved copy that stayed clean.
function resetSavedCopies(local: Storage, leagueId: string, version: string): void {
    const leagueToken = `"leagueId":${JSON.stringify(leagueId)}`
    for (const key of savedKeys()) {
        if (lookupByScopeKey.has(key) || !key.includes(leagueToken)) continue
        try {
            const entry = JSON.parse(local.getItem(key) ?? 'null') as ScreenEnvelope<unknown> | null
            if (!entry) continue
            const aboveVersion = compareLeagueVersions(entry.version, version) > 0
            if (entry.dirty && !aboveVersion) continue
            if (aboveVersion) entry.version = version
            entry.dirty = true
            persistScreenCopy(local, key, JSON.stringify(entry))
        } catch {}
    }
}

function applyVersion(leagueId: string, snapshot: LeagueVersionSnapshot): void {
    const local = storage()
    const reset = snapshot.reset === true
    if (reset && local && !fullyRestored) resetSavedCopies(local, leagueId, snapshot.version)
    for (const [key, entry] of entries) {
        if (entry.scope.leagueId !== leagueId) continue
        if (reset) {
            const aboveVersion = compareLeagueVersions(entry.version, snapshot.version) > 0
            if (!entry.dirty || aboveVersion) {
                if (aboveVersion) entry.version = snapshot.version
                forecastReads.delete(key); scoreReads.delete(key); scoreHintDirty.delete(key)
                entry.dirty = true
                revisions.set(key, (revisions.get(key) ?? 0) + 1)
                if (local) persistEntry(local, key, entry)
                publish(key)
            }
            continue
        }
        if (compareLeagueVersions(snapshot.version, entry.version) <= 0) continue
        if (screenAffected(entry.scope, snapshot, entry.version, entry.value)) {
            const changes = snapshot.changes.filter(change => compareLeagueVersions(change.version, entry.version) > 0)
            const onlyForecast = entry.scope.screen === 'home' && changes.length > 0
                && changes.every((change, index) => BigInt(change.version) === BigInt(entry.version) + BigInt(index + 1) && homeForecastOnly(change))
            const onlyScores = entry.scope.screen === 'home' && changes.length > 0
                && changes.every((change, index) => BigInt(change.version) === BigInt(entry.version) + BigInt(index + 1) && homeScoresOnly(change))
            if (onlyForecast && (!entry.dirty || forecastReads.has(key))) { forecastReads.set(key, snapshot.version); scoreReads.delete(key); scoreHintDirty.delete(key) }
            else if (onlyScores && (!entry.dirty || scoreReads.has(key) || scoreHintDirty.has(key))) { scoreReads.set(key, snapshot.version); forecastReads.delete(key); scoreHintDirty.delete(key) }
            else { forecastReads.delete(key); scoreReads.delete(key); scoreHintDirty.delete(key) }
            const wasDirty = entry.dirty
            entry.dirty = true
            // A read that began at this version already holds its changes. A second report of them must not repeat it.
            const reading = readTokens.get(key)?.version
            if (reading === undefined || compareLeagueVersions(snapshot.version, reading) > 0) revisions.set(key, (revisions.get(key) ?? 0) + 1)
            if (!wasDirty) persistEntryDirty(local, key, entry)
        } else {
            entry.version = snapshot.version
            if (local) persistEntry(local, key, entry)
        }
        publish(key)
    }
}

export function invalidateScreenViews(leagueId?: string, matches?: (entry: ScreenEnvelope<unknown>) => boolean, options?: { scoreHint?: boolean }): void {
    const local = storage()
    if (matches) {
        restore(leagueId ? key => key.includes(`"leagueId":${JSON.stringify(leagueId)}`) : undefined)
        for (const [key, entry] of entries) {
            if (leagueId && entry.scope.leagueId !== leagueId) continue
            if (!matches(entry)) continue
            if (options?.scoreHint && entry.scope.screen === 'home' && (!entry.dirty || scoreReads.has(key) || scoreHintDirty.has(key))) {
                forecastReads.delete(key)
                if (!scoreReads.has(key)) scoreHintDirty.add(key)
            } else {
                forecastReads.delete(key); scoreReads.delete(key); scoreHintDirty.delete(key)
            }
            const wasDirty = entry.dirty
            entry.dirty = true
            revisions.set(key, (revisions.get(key) ?? 0) + 1)
            if (!wasDirty) persistEntryDirty(local, key, entry)
            publish(key)
        }
        return
    }
    for (const [key, entry] of entries) {
        if (leagueId && entry.scope.leagueId !== leagueId) continue
        forecastReads.delete(key); scoreReads.delete(key); scoreHintDirty.delete(key)
        const wasDirty = entry.dirty
        entry.dirty = true
        revisions.set(key, (revisions.get(key) ?? 0) + 1)
        if (!wasDirty) persistEntryDirty(local, key, entry)
        publish(key)
    }
    if (!fullyRestored && local) {
        const leagueToken = leagueId ? `"leagueId":${JSON.stringify(leagueId)}` : null
        for (const k of savedKeys()) {
            if (lookupByScopeKey.has(k)) continue
            if (leagueToken && !k.includes(leagueToken)) continue
            try {
                const raw = local.getItem(k)
                if (!raw) continue
                if (raw.endsWith(',"dirty":false}')) {
                    persistScreenCopy(local, k, raw.slice(0, -6) + 'true}')
                } else if (!raw.endsWith(',"dirty":true}')) {
                    const parsed = JSON.parse(raw) as ScreenEnvelope<unknown>
                    if (parsed && (parsed.schema === 1 || parsed.schema === 2) && !parsed.dirty) {
                        parsed.dirty = true
                        persistScreenCopy(local, k, JSON.stringify(parsed))
                    }
                }
            } catch {}
            forecastReads.delete(k); scoreReads.delete(k); scoreHintDirty.delete(k)
            revisions.set(k, (revisions.get(k) ?? 0) + 1)
            publish(k)
        }
    }
}

type SavedProfile = { profile: { id: string; display_name: string } | null }

function savedProfile(accountId: string) {
    const scope = { screen: 'profile', accountId } as const
    const key = screenCacheKey(scope)
    const entry = cachedScreenView<SavedProfile>(scope)
    const storedKey = scopeKeyByLookup.get(key) ?? key
    // Another tab may have changed the name or preferences, or removed its copy, since this tab opened.
    let stored: ScreenEnvelope<SavedProfile> | null = null
    try {
        stored = JSON.parse(storage()?.getItem(storedKey) ?? 'null')
        if (stored?.scope?.accountId !== accountId || stored.scope.screen !== 'profile' || stored.value?.profile?.id !== accountId) stored = null
    } catch {}
    return { key, storedKey, entry: entry?.value?.profile?.id === accountId ? entry : undefined, stored }
}

export function savedProfileNames(accountId: string): Set<string> {
    const { entry, stored } = savedProfile(accountId)
    return new Set([entry, stored].flatMap(copy => copy?.value.profile?.display_name ?? []))
}

/** Returns false when a newer name is already saved. That name stays, and the copy is read again. */
export function confirmProfileName(accountId: string, displayName: string, replaces: (saved: string) => boolean): boolean {
    if (sessionOwner() !== accountId) return false
    const { key, storedKey, entry, stored } = savedProfile(accountId)
    // Even if the copy was evicted, a pre-save read must not repopulate it with the old name.
    if (pending.has(key)) revisions.set(key, (revisions.get(key) ?? 0) + 1)
    if (!entry) return true
    const newer = [stored, entry].map(copy => copy?.value.profile?.display_name)
        .find(name => name !== undefined && name !== displayName && !replaces(name))
    const local = storage()
    for (const copy of [entry, stored]) {
        if (!copy?.value.profile) continue
        // Notification receipts are keyed by the view object. Keep that identity and its age.
        copy.value.profile = { ...copy.value.profile, display_name: newer ?? displayName }
        if (newer !== undefined) copy.dirty = true
    }
    const serialized = JSON.stringify(entry)
    setEntry(key, storedKey, entry, byteLength(serialized))
    if (local && stored) persistScreenCopy(local, storedKey, JSON.stringify(stored))
    trimScreenCopies(local)
    publish(key)
    return newer === undefined
}

export function invalidateScreenView(scope: ScreenScope): void {
    const key = screenCacheKey(scope)
    const entry = cachedScreenView(scope)
    forecastReads.delete(key); scoreReads.delete(key); scoreHintDirty.delete(key)
    revisions.set(key, (revisions.get(key) ?? 0) + 1)
    if (entry) {
        const wasDirty = entry.dirty
        entry.dirty = true
        if (!wasDirty) persistEntryDirty(storage(), key, entry)
    }
    publish(key)
}

export function clearScreenViews(): void {
    if (streamGeneration !== sessionGeneration()) {
        streamGeneration = sessionGeneration()
        for (const stream of leagueStops.values()) stream.stop()
        leagueStops.clear()
    }
    epoch += 1
    entries.clear()
    latestContextByScope.clear()
    entryBytes.clear()
    scopeKeyByLookup.clear()
    lookupByScopeKey.clear()
    totalBytes = 0
    restoredStorage = null
    restoredStorageLength = -1
    fullyRestored = false
    pending.clear()
    readTokens.clear()
    checks.clear()
    verifiedAt.clear()
    revisions.clear()
    forecastReads.clear()
    scoreReads.clear()
    scoreHintDirty.clear()
    const local = storage()
    for (const key of savedKeys()) { try { local?.removeItem(key) } catch {} }
    if (local) {
        const ctxKeys: string[] = []
        for (let i = 0; i < local.length; i++) {
            const k = local.key(i)
            if (k?.startsWith(contextPrefix)) ctxKeys.push(k)
        }
        for (const key of ctxKeys) { try { local.removeItem(key) } catch {} }
    }
    for (const key of listeners.keys()) publish(key)
    for (const listener of contextListeners) listener()
}

export function subscribeScreenView(scope: ScreenScope, listener: () => void): () => void {
    const key = screenCacheKey(scope)
    const group = listeners.get(key) ?? new Set()
    group.add(listener)
    listeners.set(key, group)
    const leagueId = scope.leagueId
    let selectedStream: { count: number; stop: () => void } | undefined
    if (leagueId) {
        let stream = leagueStops.get(leagueId)
        if (!stream) {
            const hasInMemory = [...entries.values()].some(entry => entry.scope.leagueId === leagueId)
            const hasOnDisk = hasInMemory || savedKeys().some(k => k.includes(`"${leagueId}"`))
            const replayVersion = !hasOnDisk
            stream = { count: 0, stop: subscribeLeagueVersion(leagueId, snapshot => applyVersion(leagueId, snapshot), replayVersion) }
            leagueStops.set(leagueId, stream)
        }
        stream.count += 1
        selectedStream = stream
    }
    return () => {
        group.delete(listener)
        if (!group.size) { listeners.delete(key); pending.delete(key); readTokens.delete(key) }
        const stream = leagueId ? leagueStops.get(leagueId) : undefined
        if (stream && stream === selectedStream && --stream.count === 0) { stream.stop(); leagueStops.delete(leagueId!) }
    }
}

function checkVersion(scope: ScreenScope, force = false): Promise<LeagueVersionSnapshot> {
    const leagueId = scope.leagueId!
    const key = JSON.stringify([scope.accountId, leagueId])
    const existing = checks.get(key)
    if (existing) return existing
    const snapshot = leagueVersionSnapshot(leagueId)
    if (!force && snapshot.version !== '0' && snapshot.needsVerification !== true && leagueVersionsConnected(leagueId, snapshot.version, verifiedAt.get(key))) {
        applyVersion(leagueId, snapshot)
        return Promise.resolve(snapshot)
    }
    const cached = cachedScreenView(scope)
    const minimum = snapshot.version === '0' ? minimumCleanVersion(leagueId) : undefined
    const since = minimum ?? (cached && /^\d+$/.test(cached.version) ? cached.version : undefined)
    const checkedEpoch = epoch
    const task = readLeagueVersion(leagueId, since).then(snapshot => {
        if (checkedEpoch === epoch && leagueVersionSnapshot(leagueId).needsVerification !== true) verifiedAt.set(key, Date.now())
        applyVersion(leagueId, snapshot)
        return snapshot
    }).finally(() => { if (checks.get(key) === task) checks.delete(key) })
    checks.set(key, task)
    return task
}

export function revalidateScreenVersion(scope: ScreenScope): Promise<LeagueVersionSnapshot> {
    if (!scope.leagueId) return Promise.resolve({ version: '0', changes: [] })
    return checkVersion(scope, true)
}

// Home with nothing saved would stay empty through the read that replaces an overtaken reply, so that reply can be shown
// until then. It lives only as long as its read and is never saved, so nothing can take it for the latest.
export function overtakenScreenView<T>(scope: ScreenScope): T | undefined {
    return readTokens.get(screenCacheKey(scope))?.overtaken as T | undefined
}

function joinableRead(key: string): Promise<unknown> | undefined {
    const token = readTokens.get(key)
    return token?.generation === sessionGeneration() && token.epoch === epoch ? pending.get(key) : undefined
}

/** True while a read is under way that the next reader of this screen would join. */
export function screenReadPending(scope: ScreenScope): boolean {
    return joinableRead(screenCacheKey(scope)) !== undefined
}

export async function readScreenView<T>(scope: ScreenScope, options: { force?: boolean; checkVersion?: boolean } = {}): Promise<T> {
    const key = screenCacheKey(scope)
    const existing = joinableRead(key)
    const offers = scope.screen === 'trades' && scope.params?.tab === 'offers'
    if (existing) {
        // A confirmed action, an expiry or a live change may have overtaken the read already in flight.
        if ((offers || scope.screen === 'players') && options.force) revisions.set(key, (revisions.get(key) ?? 0) + 1)
        return existing as Promise<T>
    }
    const requestEpoch = epoch
    const generation = sessionGeneration()
    const token: ReadToken = { generation, epoch: requestEpoch }
    readTokens.set(key, token)
    const current = () => requestEpoch === epoch && generation === sessionGeneration() && readTokens.get(key) === token
    const task = Promise.resolve().then(async () => {
        if (!current()) throw new Error('Your account or league changed. Please retry.')
        const cached = cachedScreenView<T>(scope)
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            if (cached) return cached.value
            throw new Error('Offline. Open this screen online first.')
        }
        if (cached && scope.leagueId && options.checkVersion !== false && !options.force && !offers) await checkVersion(scope)
        if (!current()) throw new Error('Your account or league changed. Please retry.')
        const selected = cachedScreenView<T>(scope)
        // Offers also change at deadlines, without advancing the version. Recheck on return and reconnect.
        if (scope.leagueId && selected && !selected.dirty && !options.force && !offers) return selected.value
        const auth = await readAccessToken()
        if (!current() || !auth || auth.userId !== scope.accountId) throw new Error('Your account changed. Please retry.')
        let value!: T
        let version: string
        let retries = 0
        for (;;) {
            const revision = revisions.get(key) ?? 0
            const startVersion = scope.leagueId ? leagueVersionSnapshot(scope.leagueId).version : '0'
            const partialBase = !options.force && (forecastReads.get(key) === startVersion || scoreReads.get(key) === startVersion) ? cachedScreenView<T>(scope)?.value : undefined
            let partialSection = partialBase !== undefined ? forecastReads.has(key) ? 'forecast' : 'scores' : undefined
            version = token.version = startVersion
            const paginated = scope.screen === 'players' && typeof scope.params?.limit === 'number' && !scope.params.offset
            let offset = 0
            let combined: PlayerPages | undefined
            do {
                const params = partialSection ? { ...scope.params, section: partialSection, matchupId: (partialBase as { matchup?: { id?: string } }).matchup?.id }
                    : offset ? { ...scope.params, offset } : scope.params ?? {}
                const home = scope.screen === 'home' && partialSection !== 'forecast' ? prepareHomeRead(partialBase ?? selected?.value ?? token.overtaken) : undefined
                const response = await readView<T>(scope, home ? { ...params, homeTags: home.homeTags } : params, auth.token)
                if (!current()) throw new Error('Your account or league changed. Please retry.')
                const view = home ? home.decode(response) : response
                if (!partialSection && scope.screen === 'home' && params.matchupId !== undefined
                    && (view as { matchup?: { id?: string } } | null)?.matchup?.id !== String(params.matchupId).toLowerCase()) {
                    throw new Error('This matchup is not available this week.')
                }
                if (partialSection) {
                    const merged = partialSection === 'forecast' ? mergeHomeForecast(partialBase, view, version)
                        : mergeHomeScores(partialBase, view, version)
                    if (merged === undefined) { partialSection = undefined; forecastReads.delete(key); scoreReads.delete(key); scoreHintDirty.delete(key); continue }
                    value = merged as T
                } else value = view
                if (!paginated) break
                const page = value as PlayerPages
                combined = combined ? mergePlayerPage(combined, page, offset) : { ...page, nextOffset: page.players.length }
                offset += page.players.length
                value = combined as T
                if (!page.hasMore || page.players.length === 0) break
            } while (!paginated || offset < playerPageOffset(cachedScreenView<PlayerPages>(scope)?.value ?? combined!))
            // Only Home and Schedule replace view_context's season refresh counter with a league version.
            const published = (value as { context?: { version?: unknown } } | null)?.context?.version
            if (scope.screen === 'league-schedule') {
                if (typeof published !== 'string' || !/^\d+$/.test(published)) throw new Error('Could not read the schedule version.')
                version = published
            } else if (scope.screen === 'home' && typeof published === 'string' && /^\d+$/.test(published)) version = published

            const stale = scope.leagueId && screenAffected(scope, leagueVersionSnapshot(scope.leagueId), version, value)
            if (!stale && revision === (revisions.get(key) ?? 0)) break
            if (scope.screen === 'home' && !partialSection && !cachedScreenView(scope) && (value as { matchup?: unknown } | null)?.matchup) {
                token.overtaken = value
                publish(key)
            }
            const older = stale && compareLeagueVersions(version, startVersion) < 0
            if (scope.screen === 'league-schedule' || older) {
                // Two lower HTTP observations can confirm a cursor reset. Never cache a known stale reply as current.
                // One late Home reply is usually just late, so it is read again before those observations start.
                const spare = scope.screen === 'home' ? 1 : 0
                if (++retries > 2 + spare) throw new Error(spare ? 'Could not load this screen.' : 'The schedule changed while loading. Please retry.')
                if (older && retries > spare) {
                    await checkVersion(scope, true)
                    if (!current()) throw new Error('Your account or league changed. Please retry.')
                }
            }
        }
        if (scope.leagueId && (scope.screen === 'home' || scope.screen === 'league-schedule')) {
            seedLeagueVersion(scope.leagueId, version)
            invalidateOlderLeagueEntries(scope.leagueId, version, key)
        }
        saveScreenView(scope, value, version, true)
        return value
    })
    pending.set(key, task)
    try { return await task } finally { if (pending.get(key) === task) { pending.delete(key); if (readTokens.get(key) === token) readTokens.delete(key) } }
}

onSessionCachesCleared(clearScreenViews)

export function latestScreenContext(accountId: string, leagueId: string): ViewContext | undefined {
    const ctxKey = `${contextPrefix}${accountId}:${leagueId}`
    let best = latestContextByScope.get(ctxKey)
    if (!best) {
        const local = storage()
        if (local) {
            try {
                const raw = local.getItem(ctxKey)
                if (raw) {
                    const parsed = JSON.parse(raw) as { savedAt?: number; context?: ViewContext }
                    if (parsed?.context && typeof parsed.savedAt === 'number') {
                        best = { savedAt: parsed.savedAt, context: parsed.context }
                        latestContextByScope.set(ctxKey, best)
                    }
                }
            } catch {}
        }
    }
    let latest: ScreenEnvelope<unknown> | undefined
    for (const item of entries.values()) {
        if (item.scope.accountId === accountId && item.scope.leagueId === leagueId) {
            if (!latest || item.savedAt > latest.savedAt) latest = item
        }
    }
    const entryContext = (latest?.value as { context?: ViewContext } | undefined)?.context
    if (entryContext && (!best || (latest && latest.savedAt > best.savedAt))) return entryContext
    if (best) return best.context
    restore(key => key.includes(`"accountId":${JSON.stringify(accountId)}`) && key.includes(`"leagueId":${JSON.stringify(leagueId)}`))
    for (const item of entries.values()) {
        if (item.scope.accountId === accountId && item.scope.leagueId === leagueId) {
            if (!latest || item.savedAt > latest.savedAt) latest = item
        }
    }
    const fallback = (latest?.value as { context?: ViewContext } | undefined)?.context
    if (fallback && latest) latestContextByScope.set(ctxKey, { savedAt: latest.savedAt, context: fallback })
    return fallback
}

export function subscribeScreenContext(listener: () => void): () => void {
    contextListeners.add(listener)
    return () => { contextListeners.delete(listener) }
}

export async function refreshScreenVersions(leagueId?: string): Promise<void> {
    const accountId = sessionOwner()
    if (!accountId) return
    const leagues = leagueId ? [leagueId] : [...new Set([...entries.values()].filter(entry => entry.scope.accountId === accountId).flatMap(entry => entry.scope.leagueId ? [entry.scope.leagueId] : []))]
    await Promise.all(leagues.map(async id => {
        try { await checkVersion({ accountId, leagueId: id, screen: 'home' }, true) }
        catch { invalidateScreenViews(id) }
    }))
}
