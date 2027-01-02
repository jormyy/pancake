// @vitest-environment happy-dom
import { createElement } from 'react'
import { AuthClient, type SupportedStorage } from '@supabase/supabase-js'
import type { Confirmed } from '@/lib/confirmed-action'
import { nominatePlayer, withdrawNomination } from '@/lib/draft'
import { commissionerSnakePick, makeRookieSelection, makeSnakePick } from '@/lib/rookieDraft'
import { removeTradeBlockItem } from '@/lib/trades'
import { cancelWaiverClaim } from '@/lib/waivers'
import { act, cleanup, render } from '@testing-library/react'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { AuthProvider, useAuth } from '@/hooks/use-auth'
import { usePendingMutations } from '@/hooks/use-pending-mutations'
import { holdMutationReplay, pendingMutations, replayMutations } from '@/lib/cache/mutation-queue'
import { clearPersistentCaches, readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { sessionGeneration, sessionOwner, setSessionOwner } from '@/lib/session-cache-registry'
import { apiPost } from '@/lib/shared/api'
import { supabaseAuthStorageKey as key } from '@/lib/supabase'
import { authSession, fixtureProject } from '../helpers/auth-session'

const sdk = vi.hoisted(() => {
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', 'http://auth-fixture.test')
    return { getSession: vi.fn(), rpc: undefined as typeof fetch | undefined, storage: undefined as SupportedStorage | undefined,
        notify: undefined as ((event: string, session: unknown) => void) | undefined }
})
// Use the actual storage adapter, provider and full RPC fetch stack installed by the client.
vi.mock('@supabase/supabase-js', async importOriginal => ({
    ...await importOriginal<typeof import('@supabase/supabase-js')>(),
    createClient(_url: string, _key: string, options: { global: { fetch: typeof fetch }; auth: { storage: SupportedStorage } }) {
        sdk.rpc = options.global.fetch
        sdk.storage = options.auth.storage
        return { auth: {
            getSession: sdk.getSession,
            onAuthStateChange(notify: typeof sdk.notify) {
                sdk.notify = notify
                return { data: { subscription: { unsubscribe() {} } } }
            },
            startAutoRefresh() {},
        } }
    },
}))
vi.mock('@/lib/cache/screen-cache', () => ({ refreshScreenVersions: async () => {} }))

const cacheKey = 'pancake:league-memberships:v1:owner'
const members = [{ id: 'member', team_name: 'Gold', leagues: { id: 'league' } }]
function Notice() {
    const { user } = useAuth()
    usePendingMutations(user?.id)
    return user?.id ?? 'signed out'
}

afterEach(() => {
    cleanup()
    clearPersistentCaches()
    setSessionOwner(null)
    sdk.getSession.mockReset()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    localStorage.clear()
    sessionStorage.clear()
})
afterAll(() => vi.unstubAllEnvs())

type Transport = 'api' | 'rpc'
function submit(transport: Transport, id: string) {
    return transport === 'api'
        ? apiPost('/waivers/claims/claim/cancel', { memberId: 'member', requestId: id }, { queueLeagueId: 'league' })
        : sdk.rpc!(`${fixtureProject}/rest/v1/rpc/cancel_waiver_claim_atomic`, {
            method: 'POST', body: JSON.stringify({ p_claim_id: 'claim', p_request_id: id }),
        }).then(async response => response.ok ? response.json() : Promise.reject({ status: response.status, ...await response.json() }))
}

let revision = 0
async function stored(transport: Transport | 'online', expiresAt?: number) {
    const network = { onLine: false }
    vi.stubGlobal('navigator', network)
    vi.stubGlobal('fetch', () => { throw new Error('Unexpected send while offline') })
    const owner = authSession('owner', expiresAt)
    localStorage.setItem(`${key}-local-logout`, JSON.stringify({ id: crypto.randomUUID(), signedOut: false, generation: ++revision }))
    localStorage.setItem(key, JSON.stringify(owner))
    let replay!: Promise<void>
    // The queue's reconnect listener can start authorization before the provider rechecks disk.
    window.addEventListener('online', () => { replay = replayMutations() }, { once: true })
    const screen = render(createElement(AuthProvider, null, createElement(Notice)))
    const generation = sessionGeneration()
    writePersistentCache(cacheKey, members)
    const id = crypto.randomUUID()
    const outcomes: unknown[] = []
    if (transport !== 'online') {
        await act(async () => { void submit(transport, id).then(value => outcomes.push(value), error => outcomes.push(error)) })
        expect(pendingMutations().map(job => job.id)).toEqual([id])
    }
    const disk = `pancake:offline-mutation:v1:owner:${id}`
    const gap = { skip: 0, count: 0, marker: false }
    const diskStore = localStorage
    const getItem = (name: string) => {
        if ((name === key && gap.skip-- <= 0 && gap.count-- > 0) || (name === `${key}-local-logout` && gap.marker)) {
            throw new DOMException('Cannot read storage', 'SecurityError')
        }
        return diskStore.getItem(name)
    }
    vi.spyOn(window, 'localStorage', 'get').mockReturnValue(new Proxy(diskStore, {
        get: (storage, property) => property === 'getItem' ? getItem : Reflect.get(storage, property),
    }))
    const changed = async (event: StorageEventInit = { key }) => {
        await act(async () => { window.dispatchEvent(new StorageEvent('storage', event)) })
    }
    const restore = async (account = 'owner') => {
        gap.count = 0
        localStorage.setItem(key, JSON.stringify(authSession(account)))
        await changed()
    }
    return { id, generation, disk, gap, screen, outcomes, network, owner, changed, restore, replay: () => replay }
}

async function reconnect(transport: Transport, gap: 'first' | 'second' | 'repeated' | 'after send', triggerGap = true) {
    const state = await stored(transport)
    const sends: string[] = []
    const response = Promise.withResolvers<number>()
    const sent = Promise.withResolvers<void>()
    const send: typeof fetch = async (_input, init) => {
        sends.push(new Headers(init?.headers).get('x-request-id')!)
        sent.resolve()
        const status = gap === 'after send' ? await response.promise : 200
        return Response.json(status === 200 ? { ok: true, cancelled: true } : { message: 'Claim already processed' }, { status })
    }
    vi.stubGlobal('fetch', send)
    const held = Promise.withResolvers<void>()
    const waiting = Promise.withResolvers<void>()
    let reads = 0
    sdk.getSession.mockImplementation(async () => {
        if (++reads === 2) waiting.resolve()
        await held.promise
        return { data: { session: state.owner }, error: null }
    })
    state.gap.skip = gap === 'second' ? 1 : 0
    state.gap.count = gap === 'after send' ? 0 : gap === 'repeated' ? Infinity : 1
    if (gap === 'first') localStorage.setItem(key, JSON.stringify(authSession('owner', Math.floor(Date.now() / 1000) - 1)))
    state.network.onLine = true
    await act(async () => {
        window.dispatchEvent(new Event('online'))
        await waiting.promise
    })
    expect(sends).toEqual([])
    const release = async () => {
        if (gap === 'first') localStorage.setItem(key, JSON.stringify(state.owner))
        await act(async () => { held.resolve(); await state.replay() })
    }
    if (gap === 'after send') {
        await act(async () => { held.resolve(); await sent.promise })
        state.gap.count = Infinity
        if (triggerGap) await state.changed()
    }
    const reply = async (status: number) => {
        await act(async () => { response.resolve(status); await state.replay() })
    }
    return { ...state, sends, release, reply }
}

// A false retry after reconnect can turn one cancellation into a second submission with a fresh ID.
for (const transport of ['api', 'rpc'] as const) {
    it.each(['first', 'second', 'repeated', 'after send'] as const)(`preserves the ${transport} caller across a %s read gap`, async gap => {
        const state = await reconnect(transport, gap)
        const { generation, disk, id, outcomes, sends } = state
        expect(sessionGeneration()).toBe(generation)
        expect(state.screen.container.textContent).toBe('owner')
        expect(readPersistentCache(cacheKey)).toEqual(members)
        expect(localStorage.getItem(disk)).not.toBeNull()
        expect(outcomes).toEqual([])
        if (gap === 'after send') await state.reply(200)
        else await state.release()
        if (gap === 'repeated') {
            expect(sends).toEqual([])
            expect(outcomes).toEqual([])
            expect(pendingMutations()).toMatchObject([{ id, status: 'pending' }])
        }
        await state.restore()
        expect(sends).toEqual([id])
        expect(outcomes).toEqual([{ ok: true, cancelled: true }])
        expect(pendingMutations()).toEqual([])
        expect(localStorage.getItem(disk)).toBeNull()
    })

    it(`holds a new ${transport} change in a different partition without saving a live bid`, async () => {
        const state = await reconnect(transport, 'repeated')
        await state.release()
        const other = crypto.randomUUID()
        const outcomes: unknown[] = []
        await act(async () => {
            const pending = transport === 'api'
                ? apiPost('/waivers/claims/second/cancel', { memberId: 'second', requestId: other }, { queueLeagueId: 'other' })
                : sdk.rpc!(`${fixtureProject}/rest/v1/rpc/cancel_waiver_claim_atomic`, {
                    method: 'POST', body: JSON.stringify({ p_claim_id: 'second', p_league_id: 'other', p_request_id: other }),
                })
            void pending.then(() => outcomes.push('sent'), error => outcomes.push(error))
            await expect(apiPost('/draft/room/bid', { leagueId: 'auction', amount: 17 })).rejects.toThrow('before bidding')
        })
        expect(state.sends).toEqual([])
        expect(pendingMutations().map(job => job.id)).toEqual([state.id, other])
        await state.restore()
        expect(state.sends).toEqual([state.id, other])
        expect(outcomes).toEqual(['sent'])
    })

    it(`does not hand a late ${transport} answer to the next signed-in account`, async () => {
        const state = await reconnect(transport, 'after send')
        expect(state.outcomes).toEqual([])
        await state.restore('other')
        await state.reply(200)
        expect(state.screen.container.textContent).toBe('other')
        expect(state.outcomes).toMatchObject([{ message: 'Your account changed. Please retry.' }])
        expect(state.sends).toEqual([state.id])
        expect(pendingMutations()).toEqual([])
    })

    it(`keeps a permanent ${transport} refusal final if the browser goes offline before delivery`, async () => {
        const state = await reconnect(transport, 'after send')
        state.network.onLine = false
        await state.reply(409)
        state.network.onLine = true
        await state.restore()
        expect(state.sends).toEqual([state.id])
        expect(state.outcomes).toMatchObject([{ status: 409, message: 'Claim already processed' }])
        expect(pendingMutations()).toMatchObject([{ id: state.id, status: 'failed', permanent: true }])
    })

    it.each(['logout', 'switch'])(`revokes the ${transport} owner on a peer %s even while the session is unreadable`, async event => {
        const state = await reconnect(transport, 'repeated')
        expect(state.outcomes).toEqual([])
        if (event === 'logout') {
            const marker = `${key}-local-logout`
            const newValue = JSON.stringify({ id: crypto.randomUUID(), generation: ++revision, signedOut: true })
            localStorage.setItem(marker, newValue)
            await state.changed({ key: marker, newValue })
        } else {
            const newValue = JSON.stringify(authSession('other'))
            localStorage.setItem(key, newValue)
            await state.changed({ key, oldValue: JSON.stringify(state.owner), newValue })
        }
        expect(state.screen.container.textContent).toBe('signed out')
        expect(sessionOwner()).toBeNull()
        expect(readPersistentCache(cacheKey)).toBeNull()
        expect(localStorage.getItem(state.disk)).toBeNull()
        await state.release()
        if (event === 'switch') await state.restore('other')
        expect(state.screen.container.textContent).toBe(event === 'switch' ? 'other' : 'signed out')
        expect(state.outcomes).toMatchObject([{ message: 'Your account changed. Please retry.' }])
        expect(state.sends).toEqual([])
    })
}

// A blocked read must not cancel the local expiry timer or authorize a replay with expired data.
it('hides expired content during the gap and keeps the original input for valid renewal', async () => {
    vi.useFakeTimers()
    const state = await stored('api', Math.floor(Date.now() / 1000) + 2)
    state.gap.count = Infinity
    await state.changed()
    expect(state.screen.container.textContent).toBe('owner')
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(state.screen.container.textContent).toBe('signed out')
    expect(sessionOwner()).toBeNull()
    expect(readPersistentCache(cacheKey)).toBeNull()
    expect(localStorage.getItem(state.disk)).not.toBeNull()
    await state.restore()
    expect(pendingMutations()).toMatchObject([{ id: state.id, accountId: 'owner', status: 'pending' }])
    expect(state.outcomes).toHaveLength(1)
})

function authClient() {
    return new AuthClient({ url: `${fixtureProject}/auth/v1`, storage: sdk.storage, storageKey: key,
        autoRefreshToken: false, detectSessionInUrl: false, skipAutoInitialize: true })
}

// The SDK may be the only reader to encounter a denial. Its null and an acknowledged sign-out are not equivalent.
it.each(['api', 'rpc', 'online'] as const)(`keeps the pending %s input when only the sender's SDK read fails`, async transport => {
    const state = await stored(transport)
    const client = authClient()
    sdk.getSession.mockImplementation(() => client.getSession())
    const sends: string[] = []
    vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
        sends.push(new Headers(init.headers).get('x-request-id')!)
        return Response.json({ ok: true })
    })
    state.network.onLine = true
    state.gap.count = 1
    await act(async () => {
        if (transport === 'online') {
            void submit('api', state.id).then(value => state.outcomes.push(value), error => state.outcomes.push(error))
        } else await replayMutations()
    })
    expect(sends).toEqual([])
    expect(state.outcomes).toEqual([])
    expect(pendingMutations()).toMatchObject([{ id: state.id, status: 'pending' }])
    await state.restore()
    expect(sends).toEqual([state.id])
    expect(state.outcomes).toEqual([{ ok: true }])
})

// The idempotent retry is also a physical send and must wait for the same person.
for (const transport of ['api', 'rpc'] as const) {
    it.each(['503', 'lost reply'])(`holds the real ${transport} retry after a %s during a read failure`, async cause => {
        const state = await stored(transport)
        sdk.getSession.mockResolvedValue({ data: { session: state.owner }, error: null })
        const sends: string[] = []
        const first = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
            sends.push(new Headers(init.headers).get('x-request-id')!)
            if (sends.length === 1) {
                first.resolve()
                await release.promise
                if (cause === 'lost reply') throw new TypeError('Connection lost')
                return Response.json({ message: 'Temporarily unavailable' }, { status: 503 })
            }
            return Response.json({ ok: true })
        })
        state.network.onLine = true
        const replay = replayMutations()
        await first.promise
        state.gap.count = Infinity
        await state.changed()
        await act(async () => { release.resolve(); await replay })
        expect(sends).toEqual([state.id])
        expect(state.outcomes).toEqual([])
        expect(pendingMutations()).toMatchObject([{ id: state.id, status: 'pending' }])
        await state.restore()
        expect(sends).toEqual([state.id, state.id])
        expect(state.outcomes).toEqual([{ ok: true }])
    })
}

it('retains the original queued input when an empty SDK lookup is followed by a renewable expired record', async () => {
    const state = await stored('rpc')
    const expired = authSession('owner', Math.floor(Date.now() / 1000) - 1)
    localStorage.setItem(key, JSON.stringify(expired))
    sdk.getSession.mockResolvedValue({ data: { session: null }, error: null })
    state.network.onLine = true
    await state.changed()
    expect(localStorage.getItem(state.disk)).not.toBeNull()
    expect(state.screen.container.textContent).toBe('signed out')
    expect(sessionOwner()).toBeNull()
    const sends: string[] = []
    vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
        sends.push(new Headers(init.headers).get('x-request-id')!)
        return Response.json({ ok: true })
    })
    sdk.getSession.mockResolvedValue({ data: { session: state.owner }, error: null })
    await state.restore()
    expect(sends).toEqual([state.id])
    expect(pendingMutations()).toEqual([])
})

it('ignores malformed and older logout events without even starting a session lookup', async () => {
    const state = await stored('api')
    state.gap.marker = true
    state.gap.count = Infinity
    state.network.onLine = true
    sdk.getSession.mockResolvedValue({ data: { session: state.owner }, error: null })
    const marker = `${key}-local-logout`
    for (const newValue of ['{', JSON.stringify({ id: 'old', generation: revision - 1, signedOut: true }),
        JSON.stringify({ id: '', generation: revision + 1, signedOut: true }),
        JSON.stringify({ id: 'partial', generation: revision + 0.5, signedOut: true }),
        JSON.stringify({ generation: revision + 1, signedOut: true })]) {
        await state.changed({ key: marker, newValue })
    }
    expect(sdk.getSession).not.toHaveBeenCalled()
    expect(state.screen.container.textContent).toBe('owner')
    expect(localStorage.getItem(state.disk)).not.toBeNull()
})

it('acts on a newer logout event when neither the session nor the marker can be reread', async () => {
    const state = await reconnect('rpc', 'after send', false)
    state.gap.marker = true
    await state.changed({ key: `${key}-local-logout`, newValue: JSON.stringify({ id: crypto.randomUUID(), generation: ++revision, signedOut: true }) })
    expect(state.screen.container.textContent).toBe('signed out')
    await state.reply(200)
    expect(state.outcomes).toMatchObject([{ message: 'Your account changed. Please retry.' }])
    expect(localStorage.getItem(state.disk)).toBeNull()
})

it('keeps the new login’s saved work on a late SIGNED_OUT event with a failed first read', async () => {
    const state = await stored('api')
    state.gap.count = 1
    await act(async () => sdk.notify!('SIGNED_OUT', null))
    expect(state.screen.container.textContent).toBe('owner')
    expect(localStorage.getItem(state.disk)).not.toBeNull()
    expect(state.outcomes).toEqual([])
})

it.each(['gap', 'logout'])('rechecks an online cancellation immediately before dispatch after a %s', async event => {
    const state = await stored('online')
    state.network.onLine = true
    const lookup = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    sdk.getSession.mockImplementation(async () => {
        lookup.resolve()
        await release.promise
        return { data: { session: state.owner }, error: null }
    })
    const sends: string[] = []
    vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
        sends.push(new Headers(init.headers).get('x-request-id')!)
        return Response.json({ ok: true })
    })
    void cancelWaiverClaim('claim' as Confirmed<'cancel'>, 'member', 'league')
        .then(() => state.outcomes.push('saved'), error => state.outcomes.push(error))
    await lookup.promise
    if (event === 'gap') state.gap.count = Infinity
    else localStorage.removeItem(key)
    await state.changed()
    await act(async () => release.resolve())
    expect(sends).toEqual([])
    if (event === 'logout') {
        expect(state.outcomes).toMatchObject([{ message: 'Your account changed. Please retry.' }])
        expect(pendingMutations()).toEqual([])
    } else {
        expect(state.outcomes).toEqual([])
        const [pending] = pendingMutations()
        expect(pending.path).toBe('/waivers/claims/claim/cancel')
        await state.restore()
        expect(sends).toEqual([pending.id])
        expect(state.outcomes).toEqual(['saved'])
    }
})

it.each(['api', 'rpc', 'live'] as const)('stops an online %s retry during a hold without saving a live decision', async transport => {
    const state = await stored('online')
    state.network.onLine = true
    sdk.getSession.mockResolvedValue({ data: { session: state.owner }, error: null })
    const sent = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const sends: string[] = []
    vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
        sends.push(new Headers(init.headers).get('x-request-id')!)
        if (sends.length === 1) {
            sent.resolve()
            await release.promise
            return Response.json({ message: 'Unavailable' }, { status: 503 })
        }
        return Response.json({ ok: true })
    })
    const call = transport === 'live' ? apiPost('/draft/room/bid', { amount: 17, requestId: state.id }) : submit(transport, state.id)
    void call.then(value => state.outcomes.push(value), error => state.outcomes.push(error))
    await sent.promise
    state.gap.count = Infinity
    await state.changed()
    await act(async () => release.resolve())
    expect(sends).toEqual([state.id])
    if (transport === 'live') {
        expect(pendingMutations()).toEqual([])
        expect(state.outcomes).toMatchObject([{ message: expect.stringContaining('before bidding') }])
    } else {
        expect(state.outcomes).toEqual([])
        expect(pendingMutations()).toMatchObject([{ id: state.id, status: 'pending' }])
        await state.restore()
        expect(sends).toEqual([state.id, state.id])
        expect(state.outcomes).toEqual([{ ok: true }])
    }
})

// A turn can end while the session is being checked. A ready board does not authorize another account.
it.each(['changed owner', 'hold during confirmation', 'push registration'])('keeps the last send guard alongside the local check: %s', async cause => {
    const state = await stored('online')
    state.network.onLine = true
    const session = cause === 'changed owner' ? authSession('other') : state.owner
    sdk.getSession.mockResolvedValue({ data: { session }, error: null })
    const send = vi.fn(async () => Response.json({ ok: true }))
    vi.stubGlobal('fetch', send)
    const beforeSend = vi.fn(async () => { if (cause !== 'changed owner') holdMutationReplay(true) })
    const request = cause === 'push registration'
        ? apiPost('/profile/web-push/subscribe', { endpoint: 'https://push.example.test/device' }, { expectedUserId: 'owner', beforeSend })
        : makeRookieSelection('rookie', { memberId: 'member', playerId: 'prospect', destination: 'active',
            dropRosterPlayerIds: [], expectedOverallPick: 1, requestId: state.id, beforeSend })
    await act(async () => { void request.then(() => state.outcomes.push('sent'), error => state.outcomes.push(error)) })
    expect(send).not.toHaveBeenCalled()
    expect(pendingMutations()).toEqual([])
    expect(state.outcomes).toMatchObject([{ message: expect.stringMatching(cause === 'changed owner' ? /account changed/i : /session|pending action/i) }])
    if (cause !== 'changed owner') expect(beforeSend).toHaveBeenCalledOnce()
})

const heldDecisions = [
    ['nomination', () => nominatePlayer('auction', 'member', 'player')],
    ['withdrawal', () => withdrawNomination('auction', 'member', 'open')],
    ['mock pick', () => makeSnakePick('mock', 'member', 'player')],
    ['commissioner pick', () => commissionerSnakePick('rookie', 'member', 'player')],
    ['nomination with SDK denial', () => nominatePlayer('auction', 'member', 'player')],
] as const

it.each(heldDecisions)('refuses a held online %s instead of saving a decision for a later turn', async (action, decide) => {
    const state = await stored('online')
    state.network.onLine = true
    const send = vi.fn(async () => Response.json({ ok: true }))
    vi.stubGlobal('fetch', send)
    if (action === 'nomination with SDK denial') {
        state.gap.count = 1
        const client = authClient()
        sdk.getSession.mockImplementation(() => client.getSession())
    } else holdMutationReplay(true)
    await act(async () => { void decide().then(() => state.outcomes.push('sent'), error => state.outcomes.push(error)) })
    expect(pendingMutations()).toEqual([])
    expect(state.outcomes).toMatchObject([{ message: expect.stringMatching(/draft/i) }])
    sdk.getSession.mockResolvedValue({ data: { session: state.owner }, error: null })
    await state.restore()
    expect(send).not.toHaveBeenCalled()
})

// A Trade Block removal shares the same queue partition but cannot authorize a later draft turn.
it.each(heldDecisions)('rejects a held online %s even behind a waiting Trade Block removal', async (action, decide) => {
    const state = await stored('online')
    const sends: string[] = []
    vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
        sends.push(new Headers(init.headers).get('x-request-id')!)
        return Response.json({ ok: true })
    })
    if (action === 'nomination with SDK denial') {
        state.network.onLine = true
        state.gap.count = 1
        const client = authClient()
        sdk.getSession.mockImplementation(() => client.getSession())
    }
    const removal: unknown[] = []
    await act(async () => { void removeTradeBlockItem('listing', 'member').then(() => removal.push('removed'), error => removal.push(error)) })
    const [waiting] = pendingMutations()
    expect(waiting.path).toBe('/trades/block/listing/remove')
    if (!state.network.onLine) holdMutationReplay(true)
    state.network.onLine = true
    await act(async () => { void decide().then(() => state.outcomes.push('sent'), error => state.outcomes.push(error)) })
    expect(pendingMutations()).toEqual([waiting])
    expect(state.outcomes).toMatchObject([{ message: expect.stringMatching(/draft/i) }])
    expect(sends).toEqual([])
    sdk.getSession.mockResolvedValue({ data: { session: state.owner }, error: null })
    await state.restore()
    expect(sends).toEqual([waiting.id])
    expect(removal).toEqual(['removed'])
    expect(pendingMutations()).toEqual([])
})

it('hides the expired screen without deleting input when only the SDK renewal read fails', async () => {
    const state = await stored('api')
    localStorage.setItem(key, JSON.stringify(authSession('owner', Math.floor(Date.now() / 1000) - 1)))
    const client = authClient()
    sdk.getSession.mockImplementation(() => {
        state.gap.count = 1
        return client.getSession()
    })
    const failure = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.network.onLine = true
    await state.changed()
    expect(failure).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ message: 'Could not read the saved session.' }))
    expect(state.screen.container.textContent).toBe('signed out')
    expect(sessionOwner()).toBeNull()
    expect(localStorage.getItem(state.disk)).not.toBeNull()
    const sends: string[] = []
    vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
        sends.push(new Headers(init.headers).get('x-request-id')!)
        return Response.json({ ok: true })
    })
    sdk.getSession.mockResolvedValue({ data: { session: state.owner }, error: null })
    await state.restore()
    expect(sends).toEqual([state.id])
})

// Two module instances model independent tab memory over one shared origin, including the completion proof.
it.each(['complete', 'discard'] as const)('settles the original caller when another tab chooses to %s during a gap', async action => {
    const state = await reconnect('rpc', 'repeated')
    expect(state.outcomes).toEqual([])
    vi.resetModules()
    const peer = await import('@/lib/cache/mutation-queue')
    const registry = await import('@/lib/session-cache-registry')
    registry.setSessionOwner('owner')
    const peerSends: string[] = []
    try {
        expect(peer.pendingMutations().map(job => job.id)).toEqual([state.id])
        if (action === 'complete') {
            peer.configureMutationReplay(async job => { peerSends.push(job.id) }, 'rpc')
            await peer.replayMutations()
        } else peer.discardMutation(state.id)
        expect(peer.pendingMutations()).toEqual([])
        await state.changed({ key: state.disk })
        await state.release()
        await state.restore()
        expect(state.outcomes).toMatchObject([{ message: 'This action completed in another tab. Refresh to see the result.' }])
        expect(state.sends).toEqual([])
        expect(peerSends).toEqual(action === 'complete' ? [state.id] : [])
        expect(pendingMutations()).toEqual([])
    } finally {
        registry.setSessionOwner(null)
    }
})
