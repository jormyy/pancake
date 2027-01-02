import { createContext, createElement, ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { isAuthApiError, isAuthSessionMissingError, Session } from '@supabase/supabase-js'
import { inspectAuthSession, readStoredAuthState, supabase, supabaseAuthStorageKey, localAuthChangeEvent } from '@/lib/supabase'
import type { StoredAuthState } from '@/lib/auth-session'
import { clearPersistentCaches } from '@/lib/persistent-cache'
import { holdMutationReplay, retainOwnedMutations, SessionReadUnavailable } from '@/lib/cache/mutation-queue'
import { retainEditorDrafts } from '@/lib/editor-draft'
import { retainTradeDrafts } from '@/lib/trade-composer-draft'
import { postPushOwner } from '@/lib/web-push-owner'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { onLifecycle } from '@/lib/lifecycle'
// Register the Saved cleanup even on a cold launch that never imports the Players route.
import '@/lib/saved-players'

type AuthContextValue = {
    session: Session | null
    user: Session['user'] | null
    loading: boolean
    restorationStatus: StoredAuthState['status']
}

const AuthContext = createContext<AuthContextValue | null>(null)
const subscribeToHydration = () => () => {}
const online = () => typeof navigator === 'undefined' || navigator.onLine !== false
const serverAuth: AuthContextValue = { session: null, user: null, loading: true, restorationStatus: 'missing' }

function recoverSavedWork(account: string | null) {
    if (account === null) {
        postPushOwner(null)
        clearPersistentCaches({ preservePending: true })
    }
    retainOwnedMutations(account)
    retainEditorDrafts(account)
    retainTradeDrafts(account)
}

export function AuthProvider({ children }: { children: ReactNode }) {
    const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false)
    const [restored, setRestored] = useState(readStoredAuthState)
    const initial = useRef(restored)
    const [loading, setLoading] = useState(restored.session === null)

    // A pending online renewal owns its saved screens, but cannot publish a signed-in user.
    useLayoutEffect(() => {
        const { session, refreshIdentity, status } = initial.current
        if (status === 'invalid') recoverSavedWork(null)
        if (refreshIdentity) holdMutationReplay(true)
        setSessionOwner(session?.user.id ?? (online() ? refreshIdentity?.userId : null) ?? null, status === 'invalid' ? 'renewal' : 'reset')
    }, [])

    useEffect(() => {
        let active = true
        let sequence = 0
        let current = initial.current
        let publishedUserId = current.session?.user.id ?? null
        let cacheOwnerId = current.session?.user.id ?? current.refreshIdentity?.userId ?? null
        let expiryTimer: ReturnType<typeof setTimeout> | undefined
        let recoveringDamage = current.status === 'invalid'
        let restoring = false
        const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

        const commit = (next: StoredAuthState, forceClear = false, renewal: 'pending' | 'idle' | 'rejected' = 'pending', observed?: StoredAuthState) => {
            if (!active) return
            const stored = readStoredAuthState()
            // SDK cleanup can announce an older logout after a different login was saved.
            if (stored.session || stored.refreshIdentity) forceClear = false
            const blocked = stored.status === 'unavailable'
            if (blocked) {
                // An event may revoke the previous owner, never admit a new one without a readable record.
                const account = observed?.session?.user.id ?? observed?.refreshIdentity?.userId ?? next.session?.user.id
                if (forceClear || observed?.status === 'missing' || (account && cacheOwnerId && account !== cacheOwnerId)) {
                    next = { session: null, status: 'missing' }
                } else if (observed?.status === 'invalid') next = observed
                else if (cacheOwnerId) {
                    holdMutationReplay(true)
                    if (observed?.status !== 'expired' && inspectAuthSession(current.session).session) {
                        if (expiryTimer) return
                        next = current
                    } else {
                        next = { session: null, status: 'expired', refreshIdentity: { userId: cacheOwnerId } }
                        renewal = 'idle'
                    }
                } else next = stored
            } else if (next.status === 'unavailable') next = stored
            else if (next.session && stored.session?.access_token !== next.session.access_token) next = stored
            else if (!next.session && stored.session) next = stored
            else if (!next.session && next.status === 'missing' && ['expired', 'invalid'].includes(stored.status)) next = stored
            else if (!next.session && next.status === 'expired' && stored.status === 'expired') next = stored

            if (next.status === 'missing' && current.status === 'expired') next = { session: null, status: 'expired' }
            clearTimeout(expiryTimer)
            // An offline expiry hides private data but retains ownership of saved actions until refresh settles.
            const refreshOwner = renewal !== 'rejected' && next.status === 'expired' ? next.refreshIdentity?.userId ?? null : null
            const pending = !!refreshOwner && online() && !blocked && renewal === 'pending'
            const keepPublished = pending && publishedUserId === refreshOwner
            const nextOwner = next.session?.user.id ?? refreshOwner
            // A damaged record cannot identify the owner. Recheck individual drafts and actions before admission.
            if (next.status === 'invalid' && !forceClear && !recoveringDamage) {
                recoverSavedWork(null)
                recoveringDamage = true
            }
            const recovering = recoveringDamage && !forceClear
            if (recovering && nextOwner) recoverSavedWork(nextOwner)
            if (forceClear || nextOwner) recoveringDamage = false
            // Publishing null on offline expiry and republishing the same owner both invalidate live caches.
            const renewing = recovering || (!forceClear && nextOwner !== null && nextOwner === cacheOwnerId)
            if (forceClear || (!recovering && cacheOwnerId !== null && cacheOwnerId !== nextOwner)) clearPersistentCaches()
            else if (refreshOwner && !pending) clearPersistentCaches({ preservePending: true })
            cacheOwnerId = nextOwner
            current = next
            if (!keepPublished) {
                publishedUserId = next.session?.user.id ?? null
                const restoringOwner = pending && renewing && refreshOwner === initial.current.refreshIdentity?.userId
                setSessionOwner(restoringOwner ? refreshOwner : publishedUserId, renewing ? 'renewal' : 'reset')
                setRestored(previous => previous.status === next.status
                    && previous.session?.access_token === next.session?.access_token
                    && previous.refreshIdentity?.userId === next.refreshIdentity?.userId ? previous : next)
                setLoading(pending)
            }
            holdMutationReplay(!!refreshOwner || (blocked && !!next.session))
            if (next.session?.expires_at) {
                expiryTimer = setTimeout(() => {
                    const checked = inspectAuthSession(current.session)
                    if (!checked.session) sequence += 1
                    commit(checked)
                    if (!checked.session) void restore()
                }, Math.min(2_147_483_647, Math.max(0, next.session.expires_at * 1000 - Date.now())))
            }
        }

        const restore = async () => {
            if (!active || restoring || !online() || !visible()) return
            restoring = true
            const started = sequence
            try {
                const { data: { session }, error } = await supabase.auth.getSession()
                if (error) throw error
                if (active && sequence === started) commit(inspectAuthSession(session), false, 'idle')
            } catch (error) {
                if (!active || sequence !== started) return
                console.error('Could not restore the authenticated session.', error)
                const rejected = isAuthSessionMissingError(error)
                    || (isAuthApiError(error) && [400, 401, 403, 404].includes(error.status))
                const checked = inspectAuthSession(current.session)
                const renewal = rejected ? 'rejected' : error instanceof SessionReadUnavailable ? 'idle' : 'pending'
                commit(checked.session ? checked : { session: null, status: current.status === 'expired' ? 'expired' : 'unavailable' }, false, renewal)
            } finally {
                restoring = false

                if (active && sequence !== started && current.refreshIdentity) void restore()
            }
        }

        const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
            const next = inspectAuthSession(session)

            const stored = readStoredAuthState()
            if (next.session && stored.status !== 'unavailable'
                && stored.session?.access_token !== next.session.access_token) return
            if (!next.session && (stored.session || (stored.refreshIdentity && next.status === 'missing'))) return
            sequence += 1
            commit(next, event === 'SIGNED_OUT', 'pending', stored.status === 'unavailable' ? undefined : stored)
        })

        commit(current, false, 'pending', current)
        void restore()

        const resume = (event?: Event) => {
            sequence += 1
            const stored = readStoredAuthState()
            let observed = stored
            if (stored.status === 'unavailable' && event instanceof StorageEvent) {
                if (event.key === null) observed = { session: null, status: 'missing' }
                else if (event.key === supabaseAuthStorageKey && (event.oldValue !== null || event.newValue !== null)) {
                    try { observed = inspectAuthSession(JSON.parse(event.newValue ?? 'null')) }
                    catch { observed = { session: null, status: 'invalid' } }
                }
            }
            commit(stored, false, 'pending', observed)
            if (visible()) {
                supabase.auth.startAutoRefresh()
                void restore()
            } else {
                supabase.auth.stopAutoRefresh()
            }
        }
        const storageChanged = (event: StorageEvent) => {
            if (event.key === null || event.key === supabaseAuthStorageKey) resume(event)
        }
        const visibilityChanged = () => {
            if (visible()) resume()
            else supabase.auth.stopAutoRefresh()
        }
        if (typeof window !== 'undefined') {
            window.addEventListener(localAuthChangeEvent, resume)
            window.addEventListener('storage', storageChanged)
        }
        const stopLifecycle = onLifecycle(['online', 'offline', 'focus', 'visible', 'hidden'], event => {
            if (event === 'visible' || event === 'hidden') visibilityChanged()
            else resume()
        })
        return () => {
            active = false
            sequence += 1
            clearTimeout(expiryTimer)
            subscription.unsubscribe()
            if (typeof window !== 'undefined') {
                window.removeEventListener(localAuthChangeEvent, resume)
                window.removeEventListener('storage', storageChanged)
            }
            stopLifecycle()
        }
    }, [])

    const value = useMemo(() => ({
        session: restored.session,
        user: restored.session?.user ?? null,
        loading,
        restorationStatus: restored.status,
    }), [restored, loading])

    return createElement(AuthContext.Provider, { value: hydrated ? value : serverAuth }, children)
}

export function useAuth() {
    const ctx = useContext(AuthContext)
    if (!ctx) throw new Error('useAuth must be used within AuthProvider')
    return ctx
}
