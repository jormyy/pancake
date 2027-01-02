// @vitest-environment happy-dom
import type { Confirmed } from '@/lib/confirmed-action'
import '../setup-expo'
import React from 'react'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { enumerableStorage } from '../helpers/enumerable-storage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthApiError } from '@supabase/supabase-js'
import { authSession, fixtureProject } from '../helpers/auth-session'
import { authStorageKey, inspectSession, readStoredAuth } from '@/lib/auth-session'
import { clearPersistentCaches, readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { setSessionOwner, sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { discardMutation, mutationSnapshot, pendingMutations, replayMutations } from '@/lib/cache/mutation-queue'
import { cancelWaiverClaim } from '@/lib/waivers'
import { readTradeComposerDraft, saveTradeComposerDraft } from '@/lib/trade-composer-draft'
import { useAuth } from '@/hooks/use-auth'
import { useLeagueContext } from '@/contexts/league-context'
import { useBootShellHandoff } from '@/hooks/use-boot-shell-handoff'
import RootLayout from '@/app/_layout'
import { confirmAction, showSuccess } from '@/lib/alert'
import { isPwaUpdateHeld } from '@/lib/pwa-update-guard'
import SignInScreen from '@/app/(auth)/sign-in'
import type { LeagueMembership } from '@/types/app'

const mocks = vi.hoisted(() => ({
    getSession: vi.fn(), fetchUserLeagues: vi.fn(), navigate: vi.fn(),
    route: '/' as string,
    callback: null as null | ((event: string, session: unknown) => void),
    shellRemoved: vi.fn(),
}))

vi.mock('@/components/screens/player/[id]', () => ({ default: () => null }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, usePathname: () => mocks.route, useGlobalSearchParams: () => ({}),
    onNavigationStart: () => () => {},
    Link: 'link' }))
vi.mock('react-router', () => ({
    useLocation: () => ({ pathname: mocks.route }), useNavigationType: () => 'REPLACE', useNavigate: () => mocks.navigate,
    Outlet: () => React.createElement(RouteProbe),
}))
vi.mock('@/hooks/use-web-push-notifications', () => ({ useWebPushNotifications: () => {} }))
vi.mock('@/components/ui', () => ({
    Button: 'button', Input: 'input',
}))
vi.mock('@/components/auth/AuthScaffold', () => ({ AuthScaffold: ({ children }: React.PropsWithChildren) => children }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState', StatusEmptyState: 'StatusEmptyState' }))
vi.mock('@/components/LeagueAccessNotice', () => ({ LeagueAccessNotice: () => null }))
vi.mock('@/components/navigation/WebTabShell', () => ({
    WebAppShell: ({ children }: React.PropsWithChildren) => { useBootShellHandoff(); return children },
}))
vi.mock('@/lib/auth', () => ({ signIn: vi.fn() }))
vi.mock('@/lib/supabase', () => ({
    readStoredAuthState: () => readStoredAuth(window.localStorage, fixtureProject),
    inspectAuthSession: (value: unknown) => inspectSession(value, fixtureProject),
    supabaseAuthStorageKey: authStorageKey(fixtureProject), localAuthChangeEvent: 'pancake-local-auth-change',
    supabase: { auth: {
        getSession: mocks.getSession,
        onAuthStateChange: (callback: typeof mocks.callback) => {
            mocks.callback = callback
            return { data: { subscription: { unsubscribe: vi.fn() } } }
        },
        startAutoRefresh: vi.fn(), stopAutoRefresh: vi.fn(),
    } },
}))
vi.mock('@/lib/league', () => ({ fetchUserLeagues: mocks.fetchUserLeagues }))
vi.mock('@/lib/realtime', () => ({
    subscribeToTableChanges: () => ({}), unsubscribeFromTableChanges: () => {}, reportRealtimeCleanup: () => {},
}))

const day = 24 * 60 * 60 * 1000
const selectionKey = (owner = 'owner') => `pancake:selected-league:v1:${owner}`
const membershipKey = (owner = 'owner') => `pancake:league-memberships:v1:${owner}`
const membership = (id: string): LeagueMembership => ({
    id, role: 'manager', team_name: id,
    leagues: { id: `league-${id}`, name: id, invite_code: null, status: 'active', commissioner_id: 'commissioner',
        auction_budget: 200, scoring_settings: {}, playoff_start_week: 20, roster_size: 20, ir_slots: 2, taxi_slots: 0 },
})
const first = membership('first'), selected = membership('selected')
const pending = <T,>() => {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => { resolve = done })
    return { promise, resolve }
}
let snapshots: { route: string; loading: boolean; user: string | null; league: string | null; status: string }[]
let renderer: RenderResult | undefined

function RouteProbe() {
    const { user, loading, restorationStatus } = useAuth()
    const { current } = useLeagueContext()
    snapshots.push({ route: mocks.route, loading, user: user?.id ?? null, league: current?.id ?? null, status: restorationStatus })
    return React.createElement(SignInScreen)
}

function seedSession(owner = 'owner', expired = false) {
    const value = authSession(owner, Math.floor(Date.now() / 1000) + (expired ? -60 : 3600))
    window.localStorage.setItem(authStorageKey(fixtureProject), JSON.stringify(value))
    return value
}
function seedCache(key: string, value: unknown, age = 0) {
    window.localStorage.setItem(key, JSON.stringify({ version: 1, savedAt: Date.now() - age, value }))
}
async function mount() {
    await act(async () => { renderer = renderDetached(React.createElement(RootLayout)) })
}
function notice() { return Boolean(renderer?.baseElement.textContent?.includes('Your session expired')) }

beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-13T12:00:00Z'))
    const entries = new Map<string, string>()
    const localStorage = enumerableStorage({
        get length() { return entries.size }, key: (index: number) => [...entries.keys()][index] ?? null,
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => { entries.set(key, value) },
        removeItem: (key: string) => { entries.delete(key) }, clear: () => entries.clear(),
    }, () => [...entries.keys()])
    vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage }))
    vi.stubGlobal('document', Object.assign(new EventTarget(), {
        visibilityState: 'visible', getElementById: () => ({ remove: mocks.shellRemoved }),
        documentElement: { removeAttribute: vi.fn() },
    }))
    vi.stubGlobal('navigator', { onLine: true })
    setSessionOwner(null)
    clearPersistentCaches()
    mocks.route = '/'
    mocks.getSession.mockReturnValue(new Promise(() => {}))
    mocks.fetchUserLeagues.mockReturnValue(new Promise(() => {}))
    snapshots = []
    vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
    if (renderer) await act(async () => { renderer?.unmount() })
    renderer = undefined
    vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks()
})

describe('installed PWA restoration', () => {
    it('waits for an expired token refresh, then lands on the saved league without sign-in or an expired notice', async () => {
        seedSession('owner', true)
        seedCache(selectionKey(), selected.id, 7 * day)
        seedCache(membershipKey(), [first, selected], 7 * day)
        const refresh = pending<{ data: { session: unknown }; error: null }>()
        mocks.getSession.mockReturnValue(refresh.promise)
        await mount()
        expect(mocks.navigate).not.toHaveBeenCalled()
        expect(snapshots.at(-1)?.loading).toBe(true)
        expect(notice()).toBe(false)
        expect(mocks.fetchUserLeagues).not.toHaveBeenCalled()
        expect(mocks.shellRemoved).not.toHaveBeenCalled()
        await act(async () => { refresh.resolve({ data: { session: seedSession() }, error: null }) })
        expect(snapshots.at(-1)?.league).toBe(selected.id)
        expect(snapshots.every((value) => value.route !== '/sign-in' && value.league !== first.id)).toBe(true)
        expect(mocks.navigate).not.toHaveBeenCalled()
        expect(notice()).toBe(false)
        expect(mocks.shellRemoved).toHaveBeenCalled()
    })

    it('shows the expired notice when the refresh is rejected and the SDK removes its session', async () => {
        seedSession('owner', true)
        seedCache(selectionKey(), selected.id)
        const refresh = pending<{ data: { session: null }; error: AuthApiError }>()
        mocks.getSession.mockReturnValue(refresh.promise)
        await mount()
        expect(mocks.navigate).not.toHaveBeenCalled()
        await act(async () => {
            window.localStorage.removeItem(authStorageKey(fixtureProject))
            mocks.callback?.('SIGNED_OUT', null)
            refresh.resolve({ data: { session: null }, error: new AuthApiError('Refresh rejected', 400, 'refresh_token_not_found') })
        })
        expect(mocks.navigate).toHaveBeenCalledWith('/sign-in', { replace: true, state: null })
        expect(notice()).toBe(true)
        expect(readPersistentCache(selectionKey())).toBeNull()
    })

    it('settles an offline expired session without trusting its access token', async () => {
        vi.stubGlobal('navigator', { onLine: false })
        seedSession('owner', true)
        seedCache(selectionKey(), selected.id)
        await mount()
        expect(mocks.navigate).toHaveBeenCalledWith('/sign-in', { replace: true, state: null })
        expect(notice()).toBe(true)
        expect(mocks.getSession).not.toHaveBeenCalled()
        expect(mocks.fetchUserLeagues).not.toHaveBeenCalled()
        expect(snapshots.every((value) => value.user === null)).toBe(true)
        expect(readPersistentCache(selectionKey())).toBeNull()
    })

    it('retains the pending restoration on a transient refresh failure and retries on reconnect', async () => {
        seedSession('owner', true)
        seedCache(selectionKey(), selected.id)
        seedCache(membershipKey(), [first, selected])
        mocks.getSession.mockResolvedValueOnce({ data: { session: null }, error: new Error('Network down') })
        await mount()
        expect(mocks.navigate).not.toHaveBeenCalled()
        expect(notice()).toBe(false)
        expect(snapshots.at(-1)?.loading).toBe(true)
        mocks.getSession.mockImplementationOnce(async () => ({ data: { session: seedSession() }, error: null }))
        await act(async () => { window.dispatchEvent(new Event('online')) })
        expect(snapshots.at(-1)?.league).toBe(selected.id)
    })

    it('defers hidden restoration until visible without showing sign-in', async () => {
        seedSession('owner', true)
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
        await mount()
        expect(mocks.navigate).not.toHaveBeenCalled()
        expect(mocks.getSession).not.toHaveBeenCalled()
        Object.defineProperty(document, 'visibilityState', { value: 'visible' })
        mocks.getSession.mockImplementationOnce(async () => ({ data: { session: seedSession() }, error: null }))
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(snapshots.at(-1)?.user).toBe('owner')
    })

    it('clears selection and cached rows on account switch and sign-out, and rejects late auth and membership results', async () => {
        const old = seedSession()
        seedCache(selectionKey(), selected.id)
        seedCache(membershipKey(), [first, selected])
        const rows = pending<LeagueMembership[]>()
        mocks.fetchUserLeagues.mockReturnValueOnce(rows.promise)
        await mount()
        expect(snapshots.at(-1)?.league).toBe(selected.id)
        await act(async () => { mocks.callback?.('SIGNED_IN', seedSession('other')) })
        expect(readPersistentCache(selectionKey())).toBeNull()
        expect(readPersistentCache(membershipKey())).toBeNull()
        expect(snapshots.at(-1)?.league).toBeNull()
        await act(async () => { rows.resolve([first, selected]); mocks.callback?.('INITIAL_SESSION', old) })
        expect(snapshots.at(-1)?.user).toBe('other')
        expect(snapshots.at(-1)?.league).toBeNull()
        writePersistentCache(selectionKey('other'), 'other-member')
        await act(async () => { window.localStorage.removeItem(authStorageKey(fixtureProject)); mocks.callback?.('SIGNED_OUT', null) })
        expect(readPersistentCache(selectionKey('other'))).toBeNull()
        expect(snapshots.at(-1)?.user).toBeNull()
    })

    it('keeps the published user, league, and cache generation during an online token refresh', async () => {
        seedSession()
        seedCache(selectionKey(), selected.id)
        seedCache(membershipKey(), [first, selected])
        await mount()
        const generation = sessionGeneration()
        await act(async () => { await vi.advanceTimersByTimeAsync(3600_000) })
        expect(snapshots.at(-1)?.user).toBe('owner')
        expect(snapshots.at(-1)?.loading).toBe(false)
        expect(snapshots.at(-1)?.league).toBe(selected.id)
        expect(sessionGeneration()).toBe(generation)
        expect(readPersistentCache(selectionKey())).toBe(selected.id)
        expect(mocks.navigate).not.toHaveBeenCalled()
    })

    it('keeps the user and private data across repeated expired-token resume events', async () => {
        const saved = seedSession()
        seedCache(selectionKey(), selected.id)
        seedCache(membershipKey(), [first, selected])
        seedCache('pancake:trade-draft:owner', 'unsent offer')
        const refresh = pending<{ data: { session: unknown }; error: null }>()
        mocks.getSession.mockResolvedValueOnce({ data: { session: saved }, error: null })
            .mockReturnValue(refresh.promise)
        await mount()
        const generation = sessionGeneration()
        vi.setSystemTime(Date.now() + 3600_001)
        snapshots = []
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        await act(async () => { window.dispatchEvent(new Event('pageshow')) })
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(sessionGeneration()).toBe(generation)
        expect(snapshots.every(value => value.user === 'owner' && !value.loading && value.league === selected.id)).toBe(true)
        expect(readPersistentCache('pancake:trade-draft:owner')).toBe('unsent offer')
        await act(async () => { refresh.resolve({ data: { session: seedSession() }, error: null }) })
        expect(snapshots.at(-1)?.user).toBe('owner')
        expect(snapshots.at(-1)?.league).toBe(selected.id)
        expect(sessionGeneration()).toBe(generation)
        expect(mocks.navigate).not.toHaveBeenCalled()
    })

    it('publishes sign-out when a resumed expired-token refresh is rejected', async () => {
        const saved = seedSession()
        seedCache(selectionKey(), selected.id)
        seedCache(membershipKey(), [first, selected])
        const refresh = pending<{ data: { session: null }; error: AuthApiError }>()
        mocks.getSession.mockResolvedValueOnce({ data: { session: saved }, error: null })
            .mockReturnValue(refresh.promise)
        await mount()
        vi.setSystemTime(Date.now() + 3600_001)
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        await act(async () => {
            window.localStorage.removeItem(authStorageKey(fixtureProject))
            mocks.callback?.('SIGNED_OUT', null)
            refresh.resolve({ data: { session: null }, error: new AuthApiError('Refresh rejected', 400, 'refresh_token_not_found') })
        })
        expect(snapshots.at(-1)?.user).toBeNull()
        expect(snapshots.at(-1)?.loading).toBe(false)
        expect(readPersistentCache(selectionKey())).toBeNull()
        expect(mocks.navigate).toHaveBeenCalledWith('/sign-in', { replace: true, state: null })
    })

    it('clears an expired user and private data when the device goes offline during refresh', async () => {
        const saved = seedSession()
        seedCache(selectionKey(), selected.id)
        mocks.getSession.mockResolvedValueOnce({ data: { session: saved }, error: null })
        await mount()
        vi.setSystemTime(Date.now() + 3600_001)
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        vi.stubGlobal('navigator', { onLine: false })
        await act(async () => { window.dispatchEvent(new Event('offline')) })
        expect(snapshots.at(-1)?.user).toBeNull()
        expect(snapshots.at(-1)?.loading).toBe(false)
        expect(readPersistentCache(selectionKey())).toBeNull()
    })

    it.each(['offline expiry', 'cross-tab logout', 'account switch'])('drops private trade feedback on %s, not on an owner refresh', async transition => {
        vi.unstubAllGlobals()
        vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
        window.localStorage.clear()
        vi.stubGlobal('navigator', { onLine: false })
        seedSession()
        await mount()
        const accept = vi.fn()
        await act(async () => {
            confirmAction('Accept trade', 'E2E Team 2 sends $10 FAAB', accept)
            confirmAction('Drop player', 'Release E2E Player008', accept)
            showSuccess('Offer from E2E Team 2')
            window.dispatchEvent(new Event('focus'))
        })
        expect(document.querySelector('[role=dialog]')?.textContent).toContain('$10 FAAB')
        expect(document.body.textContent).toContain('Offer from E2E Team 2')
        expect(isPwaUpdateHeld()).toBe(true)
        await act(async () => {
            if (transition === 'offline expiry') vi.setSystemTime(Date.now() + 3600_001)
            else if (transition === 'cross-tab logout') window.localStorage.removeItem(authStorageKey(fixtureProject))
            else seedSession('other')
            window.dispatchEvent(new StorageEvent('storage', { key: authStorageKey(fixtureProject) }))
        })
        if (transition !== 'account switch') expect(mocks.navigate).toHaveBeenCalledWith('/sign-in', { replace: true, state: null })
        expect(document.querySelector('[role=dialog]')).toBeNull()
        expect(document.body.textContent).not.toContain('Offer from E2E Team 2')
        expect(isPwaUpdateHeld()).toBe(false)
        await act(async () => { mocks.callback?.('SIGNED_IN', seedSession('other')) })
        expect(sessionOwner()).toBe('other')
        expect(document.querySelector('[role=dialog]')).toBeNull()
        expect(accept).not.toHaveBeenCalled()
    })

    it.each(['same owner', 'other owner', 'logout', 'rejected refresh', 'other league', 'other team', 'new season'])(
        'isolates an unsent proposal through offline expiry and %s', async outcome => {
            const session = seedSession()
            mocks.getSession.mockResolvedValueOnce({ data: { session }, error: null })
            await mount()
            const draft = {
                ownerIdentity: 'owner:league-selected:selected', visit: 'proposal', seasonId: 'current',
                mode: 'propose', sourceTradeId: null, multiTeamMode: false, selectedRecipientId: 'rival',
                participantIds: ['selected', 'rival'], notes: 'Would this work before Friday?', expirationDays: '5',
                items: [
                    { kind: 'player', playerId: 'offered', fromMemberId: 'selected', toMemberId: 'rival' },
                    { kind: 'player', playerId: 'requested', fromMemberId: 'rival', toMemberId: 'selected' },
                ],
                rosterPlan: { taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: [] },
            }
            const read = (owner = draft.ownerIdentity, season = draft.seasonId) =>
                readTradeComposerDraft(owner, draft.visit, draft.mode, null, season)
            const saved = JSON.stringify(draft)
            expect(saveTradeComposerDraft(saved)).toBe(true)
            expect(read()).toEqual(draft)

            vi.stubGlobal('navigator', { onLine: false })
            await act(async () => { window.dispatchEvent(new Event('offline')) })
            await act(async () => { await vi.advanceTimersByTimeAsync(3600_001) })
            expect(sessionOwner()).toBeNull()
            expect(read()).toBeNull()
            expect(sessionStorage.getItem('pancake:trade-composer-draft')).toBe(saved)
            expect(saveTradeComposerDraft(JSON.stringify({ ...draft, notes: '' }))).toBe(false)

            if (outcome === 'logout') {
                window.localStorage.removeItem(authStorageKey(fixtureProject))
                await act(async () => { mocks.callback?.('SIGNED_OUT', null) })
            }
            vi.stubGlobal('navigator', { onLine: true })
            const account = outcome === 'other owner' ? 'other' : 'owner'
            if (outcome === 'rejected refresh') {
                const error = new AuthApiError('Rejected', 400, 'refresh_token_not_found')
                mocks.getSession.mockResolvedValueOnce({ data: { session: null }, error })
            } else {
                mocks.getSession.mockImplementationOnce(async () => ({ data: { session: seedSession(account) }, error: null }))
            }
            await act(async () => { window.dispatchEvent(new Event('online')) })
            expect(sessionOwner()).toBe(outcome === 'rejected refresh' ? null : account)
            if (outcome === 'other league') expect(read('owner:other:selected')).toBeNull()
            if (outcome === 'other team') expect(read('owner:league-selected:other')).toBeNull()
            if (outcome === 'new season') expect(read(draft.ownerIdentity, 'next')).toBeNull()
            if (outcome === 'other owner') {
                expect(sessionStorage.getItem('pancake:trade-composer-draft')).toBeNull()
                expect(saveTradeComposerDraft(saved)).toBe(false)
                expect(read('other:league-selected:selected')).toBeNull()
            }
            expect(read()).toEqual(outcome === 'same owner' ? draft : null)
            expect(sessionStorage.getItem('pancake:trade-composer-draft')).toBe(outcome === 'same owner' ? saved : null)
        },
    )

    it.each(['same owner', 'other owner', 'logout', 'rejected refresh'])('isolates an offline cancellation through expiry and %s', async outcome => {
        vi.stubGlobal('navigator', { onLine: false })
        seedSession()
        seedCache(selectionKey(), selected.id)
        seedCache(membershipKey(), [first, selected])
        const sends: { id: string | null; body: unknown }[] = []
        vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
            if (url.endsWith('/cancel')) sends.push({ id: new Headers(init.headers).get('x-request-id'), body: JSON.parse(String(init.body)) })
            return Response.json({ ok: true, version: '1', changes: [] })
        })
        await mount()
        const cancel = (id: string) => cancelWaiverClaim(id as Confirmed<'cancel'>, selected.id, selected.leagues.id).catch(error => error.message)
        await act(async () => { void cancel('discarded') })
        const discarded = pendingMutations()[0]
        await act(async () => { discardMutation(discarded.id); void cancel('future') })
        const saved = pendingMutations()[0]
        const input = `pancake:offline-mutation:v1:owner:${saved.id}`
        const proof = `pancake:offline-mutation-done:v1:owner:${discarded.id}`
        expect(saved.path).toBe('/waivers/claims/future/cancel')
        expect(renderer?.baseElement.textContent).toContain('1 action pending')
        await act(async () => { await vi.advanceTimersByTimeAsync(3600_001) })
        expect(sessionOwner()).toBeNull()
        expect(snapshots.at(-1)).toMatchObject({ user: null, league: null, status: 'expired' })
        expect(readPersistentCache(membershipKey())).toBeNull()
        expect(mutationSnapshot()).toEqual([])
        expect(pendingMutations('owner')).toEqual([])
        expect(window.localStorage.getItem(input)).toBe(JSON.stringify(saved))
        expect(window.localStorage.getItem(proof)).not.toBeNull()
        expect(sends).toEqual([])

        if (outcome === 'logout') {
            window.localStorage.removeItem(authStorageKey(fixtureProject))
            await act(async () => { mocks.callback?.('SIGNED_OUT', null) })
        } else if (outcome === 'other owner') {
            await act(async () => { mocks.callback?.('SIGNED_IN', seedSession('other')) })
        } else {
            await act(async () => { renderer?.unmount() })
            await mount()
            expect(window.localStorage.getItem(input)).not.toBeNull()
            vi.stubGlobal('navigator', { onLine: true })
            const error = outcome === 'rejected refresh' ? new AuthApiError('Rejected', 400, 'refresh_token_not_found') : new Error('Network down')
            mocks.getSession.mockResolvedValueOnce({ data: { session: null }, error })
            await act(async () => { window.dispatchEvent(new Event('online')) })
            expect(sends).toEqual([])
            if (outcome === 'same owner') {
                expect(window.localStorage.getItem(input)).not.toBeNull()
                window.localStorage.setItem('pancake:offline-mutations:v1', JSON.stringify([discarded, saved]))
            }
        }
        if (outcome !== 'same owner') {
            expect(window.localStorage.getItem(input)).toBeNull()
            expect(window.localStorage.getItem(proof)).toBeNull()
        }
        vi.stubGlobal('navigator', { onLine: true })
        mocks.getSession.mockImplementation(async () => ({ data: { session: seedSession() }, error: null }))
        await act(async () => { window.dispatchEvent(new Event('online')) })
        expect(sends).toHaveLength(outcome === 'same owner' ? 1 : 0)
        await act(async () => { await replayMutations() })
        expect(sessionOwner()).toBe('owner')
        expect(window.localStorage.getItem(input)).toBeNull()
        expect(pendingMutations()).toEqual([])
        console.log(JSON.stringify({ outcome, savedId: saved.id, sends }))
        expect(sends).toEqual(outcome === 'same owner' ? [{ id: saved.id, body: { memberId: selected.id, requestId: saved.id } }] : [])
    })

    it('keeps the same user object across unchanged resume and restore events', async () => {
        const saved = seedSession()
        mocks.getSession.mockImplementation(async () => ({ data: { session: JSON.parse(JSON.stringify(saved)) }, error: null }))
        const users: unknown[] = []
        function IdentityProbe() {
            const { user } = useAuth()
            React.useEffect(() => { users.push(user) }, [user])
            return null
        }
        const { AuthProvider } = await import('@/hooks/use-auth')
        await act(async () => { renderer = renderDetached(React.createElement(AuthProvider, null, React.createElement(IdentityProbe))) })
        for (const event of ['focus', 'pageshow', 'online']) {
            await act(async () => { window.dispatchEvent(new Event(event)) })
        }
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(users).toHaveLength(1)
        vi.setSystemTime(Date.now() + 1000)
        const changed = seedSession()
        mocks.getSession.mockResolvedValue({ data: { session: changed }, error: null })
        await act(async () => { mocks.callback?.('TOKEN_REFRESHED', changed) })
        expect(users).toHaveLength(2)
    })

    it('does not reread auth storage or publish auth state when visibility becomes hidden', async () => {
        seedSession()
        await mount()
        const read = vi.spyOn(window.localStorage, 'getItem')
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(read).not.toHaveBeenCalled()
    })

    it('restores the latest expired owner after a resume supersedes an in-flight refresh', async () => {
        const old = seedSession('owner', true)
        seedCache(selectionKey(), selected.id)
        const refresh = pending<{ data: { session: unknown }; error: null }>()
        mocks.getSession.mockReturnValueOnce(refresh.promise)
        await mount()
        mocks.getSession.mockImplementationOnce(async () => ({ data: { session: seedSession('other') }, error: null }))
        await act(async () => {
            seedSession('other', true)
            window.dispatchEvent(new Event('pancake-local-auth-change'))
            mocks.callback?.('INITIAL_SESSION', null)
        })
        expect(mocks.navigate).not.toHaveBeenCalled()
        expect(readPersistentCache(selectionKey())).toBeNull()
        await act(async () => { refresh.resolve({ data: { session: old }, error: null }) })
        expect(snapshots.at(-1)?.user).toBe('other')
        expect(mocks.getSession).toHaveBeenCalledTimes(2)
    })

    it('retains an expired notice when startup returns no session after removing rejected auth', async () => {
        seedSession('owner', true)
        const refresh = pending<{ data: { session: null }; error: null }>()
        mocks.getSession.mockReturnValue(refresh.promise)
        await mount()
        await act(async () => {
            window.localStorage.removeItem(authStorageKey(fixtureProject))
            refresh.resolve({ data: { session: null }, error: null })
        })
        expect(mocks.navigate).toHaveBeenCalledWith('/sign-in', { replace: true, state: null })
        expect(notice()).toBe(true)
    })

    it('does not admit a session without a refresh token or with a mismatched token subject', async () => {
        for (const value of [
            { ...authSession('owner'), refresh_token: '' },
            { ...authSession('owner'), user: { id: 'other', aud: 'authenticated' } },
        ]) {
            window.localStorage.setItem(authStorageKey(fixtureProject), JSON.stringify(value))
            await mount()
            expect(snapshots.at(-1)?.user).toBeNull()
            expect(snapshots.at(-1)?.status).toBe('invalid')
            expect(mocks.navigate).toHaveBeenCalledWith('/sign-in', { replace: true, state: null })
            await act(async () => { renderer?.unmount() })
        }
    })

    it('does not replace a saved choice using a stale list that omits it', async () => {
        seedSession()
        seedCache(selectionKey(), selected.id)
        seedCache(membershipKey(), [first])
        const rows = pending<LeagueMembership[]>()
        mocks.fetchUserLeagues.mockReturnValue(rows.promise)
        await mount()
        expect(readPersistentCache(selectionKey())).toBe(selected.id)
        expect(snapshots.at(-1)?.league).toBeNull()
        await act(async () => { rows.resolve([first, selected]) })
        expect(snapshots.at(-1)?.league).toBe(selected.id)
        expect(snapshots.every((value) => value.league !== first.id)).toBe(true)
    })

    it('shows week-old memberships while revalidating and falls back safely when the selected membership is removed', async () => {
        seedSession()
        seedCache(selectionKey(), selected.id, 7 * day)
        seedCache(membershipKey(), [first, selected], 7 * day)
        const rows = pending<LeagueMembership[]>()
        mocks.fetchUserLeagues.mockReturnValue(rows.promise)
        await mount()
        expect(snapshots.at(-1)?.league).toBe(selected.id)
        await act(async () => { rows.resolve([first]) })
        expect(snapshots.at(-1)?.league).toBe(first.id)
        expect(readPersistentCache(selectionKey())).toBe(first.id)
        expect(readPersistentCache(membershipKey())).toEqual([first])
    })
})

describe('startup cache durability', () => {
    it('keeps the league choice without an age limit and keeps memberships for thirty days', () => {
        setSessionOwner('owner')
        writePersistentCache(selectionKey(), selected.id)
        writePersistentCache(membershipKey(), [first, selected])
        vi.setSystemTime(Date.now() + 7 * day)
        expect(readPersistentCache(selectionKey())).toBe(selected.id)
        expect(readPersistentCache(membershipKey())).toEqual([first, selected])
        vi.setSystemTime(Date.now() + 24 * day)
        expect(readPersistentCache(selectionKey())).toBe(selected.id)
        expect(readPersistentCache(membershipKey())).toBeNull()
        vi.setSystemTime(Date.now() + 365 * day)
        expect(readPersistentCache(selectionKey())).toBe(selected.id)
    })

    it('protects startup entries from global and player-search pruning', () => {
        setSessionOwner('owner')
        writePersistentCache(selectionKey(), selected.id)
        writePersistentCache(membershipKey(), [first, selected])
        vi.setSystemTime(Date.now() + 1000)
        for (let index = 0; index < 80; index++) writePersistentCache(`pancake:test:${index}`, index)
        for (let index = 0; index < 20; index++) writePersistentCache(`pancake:player-search:${index}`, index)
        expect(readPersistentCache(selectionKey())).toBe(selected.id)
        expect(readPersistentCache(membershipKey())).toEqual([first, selected])
        expect(readPersistentCache('pancake:test:0')).toBeNull()
        expect(readPersistentCache('pancake:player-search:0')).toBeNull()
        expect(readPersistentCache('pancake:player-search:19')).toBe(19)
    })
})
