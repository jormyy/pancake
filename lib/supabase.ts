import { queuedRpcFetch } from '@/lib/cache/rpc-queue'
import { createClient, isAuthApiError, isAuthRetryableFetchError, isAuthSessionMissingError } from '@supabase/supabase-js'
import { Database } from '@/types/database'
import { bindAccount, fenceDataRequests } from '@/lib/session-fetch'
import { authStorageKey, inspectSession, readStoredAuth, type StoredAuthState } from '@/lib/auth-session'
import { createAuthStorage } from '@/lib/auth-storage'
import { createAuthInvalidation } from '@/lib/auth-invalidation'
import { sessionGeneration, setSessionOwner } from '@/lib/session-cache-registry'
import { authNavigatorLock, createAuthClientLock } from '@/lib/auth-lock'
import { createAuthStorageLock } from '@/lib/auth-storage-lock'
import { createAuthLogoutGuard } from '@/lib/auth-logout-guard'
import { clearPersistentCaches } from '@/lib/persistent-cache'
import { createMutationFetch, guardedRpcNames, takeRequestId } from '@/lib/api-client'
import { limitAnswer } from '@/lib/shared/answer'
import { unanswered } from '@/lib/shared/errors'

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL!
const supabasePublicKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY!
const SUPABASE_URL_OVERRIDE_KEY = 'PANCAKE_SUPABASE_URL'
const SUPABASE_PUBLIC_KEY_OVERRIDE_KEY = 'PANCAKE_SUPABASE_PUBLIC_KEY'

const overrideParamName = (key: string): string | null => {
    if (key === SUPABASE_URL_OVERRIDE_KEY) return 'pancake_supabase_url'
    if (key === SUPABASE_PUBLIC_KEY_OVERRIDE_KEY) return 'pancake_supabase_public_key'
    return null
}

function runtimeSupabaseOverride(key: string): string | null {
    if (process.env.NODE_ENV === 'production') return null
    if (typeof window === 'undefined') return null

    try {
        const paramName = overrideParamName(key)
        const paramValue = paramName ? new URLSearchParams(window.location.search).get(paramName) : null
        if (paramValue) {
            window.localStorage.setItem(key, paramValue)
            return paramValue
        }
        return window.localStorage.getItem(key)
    } catch {
        return null
    }
}

const resolvedSupabaseUrl = runtimeSupabaseOverride(SUPABASE_URL_OVERRIDE_KEY) ?? supabaseUrl
const resolvedSupabasePublicKey = runtimeSupabaseOverride(SUPABASE_PUBLIC_KEY_OVERRIDE_KEY) ?? supabasePublicKey
export const supabaseAuthStorageKey = authStorageKey(resolvedSupabaseUrl)
export const localAuthChangeEvent = 'pancake-local-auth-change'
const authStorage = createAuthInvalidation(
    createAuthStorage(() => typeof window === 'undefined' ? null : window.localStorage),
    createAuthStorage(() => typeof window === 'undefined' ? null : window.sessionStorage),
    supabaseAuthStorageKey,
    () => {
        if (typeof window !== 'undefined') window.dispatchEvent(new Event(localAuthChangeEvent))
    },
)
const logoutChannel = typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel(`${supabaseAuthStorageKey}-local-logout`) : null
function receiveRevision(data: unknown) {
    const value = data as { id?: unknown; signedOut?: unknown; generation?: unknown }
    if (typeof value?.id === 'string' && value.id.trim() && typeof value.signedOut === 'boolean'
        && typeof value.generation === 'number' && Number.isSafeInteger(value.generation) && value.generation > 0) {
        authStorage.receive({ id: value.id, signedOut: value.signedOut, generation: value.generation })
    }
}
if (logoutChannel) logoutChannel.onmessage = event => receiveRevision(event.data)
if (typeof window !== 'undefined') window.addEventListener('storage', event => {
    if (event.key !== authStorage.revisionKey || !event.newValue) return
    let marker: unknown
    try { marker = JSON.parse(event.newValue) } catch { return }
    receiveRevision(marker)
})

const writeAuthStorage = createAuthStorageLock(supabaseAuthStorageKey)
const logoutGuard = createAuthLogoutGuard(authStorage, supabaseAuthStorageKey, resolvedSupabaseUrl, writeAuthStorage)
export const captureLocalAuthSession = logoutGuard.capture
export const localAuthSessionMatches = logoutGuard.matches

export async function invalidateLocalAuthSession(expected: ReturnType<typeof captureLocalAuthSession>, stillCurrent: () => boolean): Promise<boolean> {
    const clear = async () => {
        const work = () => {
            if (!stillCurrent() || !logoutGuard.matches(expected)) return false
            clearPersistentCaches()
            authStorage.invalidate(expected.available)
            setSessionOwner(null)
            if (expected.available) logoutChannel?.postMessage(authStorage.current())
            return true
        }

        return expected.available ? writeAuthStorage(work) : work()
    }
    if (typeof navigator !== 'undefined' && navigator.locks) {
        return authNavigatorLock(`lock:${supabaseAuthStorageKey}`, 10_000, clear)
    }
    return clear()
}

export function inspectAuthSession(value: unknown): StoredAuthState {
    return inspectSession(value, resolvedSupabaseUrl)
}

export function readStoredAuthState(): StoredAuthState {
    if (typeof window === 'undefined') return { session: null, status: 'missing' }
    const stored = authStorage.read(supabaseAuthStorageKey)
    return stored.available || stored.signedOut
        ? readStoredAuth({ getItem: () => stored.value }, resolvedSupabaseUrl)
        : { session: null, status: 'unavailable' }
}

export const supabase = createClient<Database>(
    resolvedSupabaseUrl,
    resolvedSupabasePublicKey,
    {
        auth: {
            storageKey: supabaseAuthStorageKey,
            storage: logoutGuard.sdkStorage,
            autoRefreshToken: true,
            persistSession: true,
            detectSessionInUrl: false,
            ...(typeof navigator !== 'undefined' && navigator.locks ? { lock: createAuthClientLock() } : {}),
        },
        // PostgREST retries would resend a request the session fence rejected, with the previous user's headers.
        db: { retry: false },
        global: { fetch: authStorage.fetch(fenceDataRequests(queuedRpcFetch(limitAnswer(createMutationFetch((input, init) => fetch(input, init), sessionGeneration)), resolvedSupabaseUrl, resolvedSupabasePublicKey))) },
    },
)

const rpc = supabase.rpc
supabase.rpc = ((...call: Parameters<typeof rpc>) => {
    const request = bindAccount(rpc.apply(supabase, call))
    const id = guardedRpcNames.has(call[0]) ? takeRequestId() : undefined
    return id ? request.setHeader('x-request-id', id) : request
}) as typeof rpc

type SessionTokens = { access_token: string; refresh_token: string }

export function readStoredSessionTokens(): SessionTokens | null {
    if (typeof window === 'undefined') return null
    const stored = authStorage.read(supabaseAuthStorageKey)
    if (!stored.available || !stored.value) return null
    try {
        const session = JSON.parse(stored.value) as Partial<SessionTokens>
        return typeof session.access_token === 'string' && typeof session.refresh_token === 'string' && session.refresh_token
            ? { access_token: session.access_token, refresh_token: session.refresh_token }
            : null
    } catch {
        return null
    }
}

/** A client that acts only for the session given to it. The shared one acts for whichever session is saved when it sends. */
const detachedClient = () => createClient<Database>(resolvedSupabaseUrl, resolvedSupabasePublicKey, {
    auth: {
        storageKey: `${supabaseAuthStorageKey}-detached`,
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
    },
    global: { fetch: limitAnswer((input, init) => fetch(input, init)) },
})

export async function updateSessionPassword(tokens: SessionTokens, password: string, assertCurrent: () => void): Promise<void> {
    const detached = detachedClient()
    const { error: sessionError } = await detached.auth.setSession({ access_token: tokens.access_token, refresh_token: tokens.refresh_token })
    if (sessionError) throw sessionError
    assertCurrent()
    const { error } = await detached.auth.updateUser({ password })
    if (error) throw isAuthRetryableFetchError(error) ? unanswered() : error
}

export async function revokeDetachedSession(
    tokens: SessionTokens,
    beforeRevoke: (accessToken: string) => Promise<void>,
): Promise<boolean> {
    const detached = detachedClient()
    const { data, error } = await detached.auth.setSession(tokens)

    if (error) {
        return isAuthSessionMissingError(error)
            || (isAuthApiError(error) && [400, 401, 403, 404].includes(error.status))
    }
    if (!data.session) return false
    await beforeRevoke(data.session.access_token)
    const { error: signOutError } = await detached.auth.signOut()
    return !signOutError
}
