// @vitest-environment happy-dom
import { Activity, createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { createClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { storedDraftYear } from '@/lib/picks'
import { fixtureProject } from '../../helpers/auth-session'

const device = vi.hoisted(() => ({ owner: 'manager', onLine: false, token: Promise.resolve('fixture'), rpc: vi.fn(), read: vi.fn(), reply: vi.fn(), rejectNote: false, rejectOffer: false }))
vi.mock('@/lib/supabase', () => ({ supabase: {
    rpc: device.rpc,
    auth: { getSession: async () => ({ data: { session: { user: { id: device.owner }, access_token: await device.token } } }) },
} }))
vi.mock('@/lib/cache/screen-cache', async original => ({
    ...await original<typeof import('@/lib/cache/screen-cache')>(), refreshScreenVersions: async () => {}, invalidateScreenViews() {},
}))
const Owner = createContext('manager')
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: useContext(Owner) } }) }))
vi.mock('@/components/WebPushSettings', () => ({ WebPushSettings: () => null }))
vi.mock('@/hooks/use-roster-hold-ready', () => ({ useRosterHoldReady: () => true }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: member, currentLeague: { id: 'league', status: 'active' }, memberships: [member], online: device.onLine,
}) }))
vi.mock('@/hooks/use-screen-view', async () => {
    const { cachedScreenView, subscribeScreenView } = await import('@/lib/cache/screen-cache')
    return { useScreenView(scope: import('@/lib/cache/screen-cache').ScreenScope | null) {
        const owner = scope?.screen === 'profile' ? scope.accountId : null
        const subscribe = useCallback((listener: () => void) => owner
            ? subscribeScreenView({ accountId: owner, screen: 'profile' }, listener) : () => {}, [owner])
        const data = useSyncExternalStore(
            subscribe,
            () => scope?.screen === 'profile' ? cachedScreenView(scope)?.value : scope?.screen === 'trade-block' ? block : undefined,
        )
        return { loaded: true, refresh: async () => true, data }
    } }
})

const member = { id: 'member', team_name: 'Owls', role: 'manager' }
const pick = (pickId: string, round: number) => ({ kind: 'pick' as const, pickId, seasonYear: storedDraftYear(2027), round, originalTeamName: 'Owls' })
const listing = { id: 'listing', memberId: 'member', teamName: 'Owls', updatedAt: '', note: 'Looking for guards', asset: pick('listed', 1) }
const block = { context: { seasonId: 'season' }, items: [listing], picks: [pick('own', 2), pick('acquired', 3)], roster: [], avgMap: {}, avgStatsMap: {} }
let profile: { profile: { id: string }; preferences: import('@/lib/notification-preferences').NotificationPreferences }
let primed: typeof profile | undefined
const sent: { path: string; body: Record<string, unknown>; id: string | null }[] = []
const send: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input.toString(), fixtureProject).pathname
    if (path.endsWith('/view_profile')) return device.read()
    const body = JSON.parse(String(init?.body))
    const id = new Headers(init?.headers).get('x-request-id')
    sent.push({ path, body, id })
    if (device.rejectOffer && body.p_settings?.events?.trade_offered === false) return Response.json({ message: 'Refused' }, { status: 409 })
    if (device.rejectNote && body.note) return Response.json({ message: 'Retry later' }, { status: 429 })
    return device.reply(id, body) ?? Response.json({ ok: true, tradeBlockItemId: 'listing' })
}

async function start(owner = 'manager', token = Promise.resolve('fixture')) {
    vi.resetModules()
    device.owner = owner
    device.token = token
    const session = await import('@/lib/session-cache-registry')
    session.setSessionOwner(owner)
    const { queuedRpcFetch } = await import('@/lib/cache/rpc-queue')
    const { createMutationFetch } = await import('@/lib/api-client')
    const db = createClient(fixtureProject, 'public', {
        accessToken: () => token, db: { retry: false },
        global: { fetch: queuedRpcFetch(createMutationFetch(send, session.sessionGeneration), fixtureProject, 'public') },
    })
    device.rpc.mockImplementation(db.rpc.bind(db))
    await import('@/lib/shared/api')
    const { DEFAULT_NOTIFICATION_PREFERENCES } = await import('@/lib/notification-preferences')
    profile = { profile: { id: owner }, preferences: DEFAULT_NOTIFICATION_PREFERENCES }
    return import('@/lib/cache/mutation-queue')
}

async function open(view: 'alerts' | 'block', notice = false) {
    const { OfflineMutationNotice } = await import('@/components/OfflineMutationNotice')
    const { createMemoryRouter, RouterProvider } = await import('react-router')
    const { FeedbackProvider } = await import('@/components/ui/feedback')
    const { default: Screen } = view === 'alerts' ? await import('@/components/screens/modals/notification-settings') : await import('@/components/screens/tabs/trades')
    const router = createMemoryRouter([{ path: '*', element: <Screen /> }], { initialEntries: [view === 'alerts' ? '/notifications' : '/trades?tab=block'] })
    const { saveScreenView } = await import('@/lib/cache/screen-cache')
    const replaceProfile = (next: typeof profile) => {
        saveScreenView({ accountId: next.profile.id, screen: 'profile' }, next, '0')
        primed = next
    }
    if (view === 'alerts' && primed !== profile) replaceProfile(profile)
    const tree = () => <Owner value={device.owner}><FeedbackProvider>{notice && <OfflineMutationNotice />}<RouterProvider router={router} useTransitions={false} /></FeedbackProvider></Owner>
    const mounted = render(tree())
    return { ...mounted, replaceProfile: (next: typeof profile) => act(() => { replaceProfile(next); mounted.rerender(tree()) }) }
}

function refuseWrite(field: string) {
    const setItem = (name: string, value: string) => {
        if (name.startsWith('pancake:offline-mutation:v1:') && JSON.parse(value).body.includes(field)) {
            throw new DOMException('Storage is full', 'QuotaExceededError')
        }
        storage.setItem(name, value)
    }
    const storage = window.localStorage
    vi.stubGlobal('localStorage', new Proxy(storage, {
        get: (target, key) => key === 'setItem' ? setItem : Reflect.get(target, key),
    }))
}

beforeEach(() => {
    device.onLine = device.rejectNote = device.rejectOffer = false
    vi.stubGlobal('navigator', device)
    vi.stubGlobal('fetch', send)
    vi.stubGlobal('alert', vi.fn())
    // resetModules starts a new queue, but the old window would still replay on every online event.
    const listen = vi.spyOn(window, 'addEventListener')
    return () => {
        for (const [event, handler, options] of listen.mock.calls) {
            if (event === 'online') window.removeEventListener(event, handler, options)
        }
        listen.mockRestore()
    }
})
afterEach(() => {
    cleanup()
    device.read.mockReset()
    device.reply.mockReset()
    device.rpc.mockReset()
    sent.length = 0
    vi.unstubAllGlobals()
    localStorage.clear()
})

const offer = 'Trades: New offer', counter = 'Trades: Counteroffer'
const tap = (label: string) => fireEvent.click(screen.getByLabelText(label))
const checked = (label: string) => screen.getByLabelText(label).getAttribute('aria-checked')
const list = (round: number) => `List 2027 Round ${round} pick on trade block`

// A Profile round trip must not give the second visit another path around a held save.
it.each(['success', 'network', '503', 'inverse', 'online', 'return before second',
    ...['success', 'network', '503'].flatMap(result => [`Back ${result}`, `Back inverse ${result}`]),
])('saves All notifications in tap order across a held first response: %s', async outcome => {
    const queue = await start()
    device.onLine = true
    const initial = !outcome.includes('inverse')
    profile = { ...profile, preferences: { ...profile.preferences, masterEnabled: initial } }
    let view = await open('alerts')
    const master = 'All notifications'
    const first = Promise.withResolvers<void>()
    const receipts = new Map<string, boolean>()
    device.reply.mockImplementation(async (id, body) => {
        if (sent.length === 1) {
            await first.promise
            if (outcome.endsWith('network')) throw new TypeError('Connection lost')
            if (outcome.endsWith('503')) return new Response(null, { status: 503 })
        }
        // A retry with the same request ID returns the original receipt without another write.
        if (!receipts.has(id)) receipts.set(id, body.p_settings.masterEnabled)
        return new Response(null, { status: 204 })
    })
    await act(async () => { tap(master) })
    expect(sent).toHaveLength(1)
    if (outcome !== 'return before second') tap(master)
    if (outcome.startsWith('Back') || outcome === 'return before second') {
        view.unmount()
        profile = { ...profile }
        view = await open('alerts')
        if (outcome === 'return before second') {
            expect.soft(checked(master)).toBe('false')
            tap(master)
        }
    }
    if (outcome !== 'online') {
        device.onLine = false
        act(() => { window.dispatchEvent(new Event('offline')) })
    }
    tap(master)
    expect(checked(master)).toBe(String(!initial))
    expect.soft(queue.pendingMutations().map(job => JSON.parse(job.body).p_settings.masterEnabled)).toEqual([!initial, initial, !initial])
    await act(async () => first.resolve())
    await act(async () => {
        device.onLine = true
        window.dispatchEvent(new Event('online'))
        await queue.replayMutations()
    })
    expect(queue.pendingMutations()).toEqual([])
    expect.soft([...receipts.values()]).toEqual([!initial, initial, !initial])
    expect.soft(checked(master)).toBe(String(!initial))
    view.unmount()
    profile = { ...profile, preferences: { ...profile.preferences, masterEnabled: [...receipts.values()].at(-1) } }
    await open('alerts')
    expect(checked(master)).toBe(String(!initial))
    expect(checked(offer)).toBe(String(!initial))
})

it('reflects Retry saved action on the still-open switch after a 429', async () => {
    const queue = await start()
    await open('alerts', true)
    const master = 'All notifications'
    device.reply.mockReturnValueOnce(Response.json({ message: 'Slow down' }, { status: 429 }))
    tap(master)
    device.onLine = true
    await act(async () => queue.replayMutations())
    expect(checked(master)).toBe('true')
    await act(async () => { tap('Retry saved action'); await queue.replayMutations() })
    expect(queue.pendingMutations()).toEqual([])
    expect(sent.map(r => r.id)).toEqual([sent[0].id, sent[0].id])
    expect(checked(master)).toBe('false')
})

// A missed turn cannot be taken back, so no alert save may hold up a live draft action, however it was left waiting.
it.each(['held', 'held through a reload', 'refused until Retry', 'refused until Retry, then reloaded', 'left by an earlier version'])('makes an alert tap durable without holding up a live pick or nomination: %s', async left => {
    let queue = await start()
    device.onLine = left !== 'left by an earlier version'
    const view = await open('alerts', true)
    const save = Promise.withResolvers<Response>(), firstPage = Promise.withResolvers<Response>()
    device.reply.mockImplementation(async (_id, body) => {
        if (!body.p_settings?.events) return Response.json({ ok: true })
        // The first page is gone by then, so its reply must not settle anything the second page shows.
        if (left === 'held through a reload' && sent.length === 1) return firstPage.promise
        return left.startsWith('refused') ? Response.json({ message: 'Slow down' }, { status: 429 }) : (await save.promise).clone()
    })
    await act(async () => { tap(offer) })
    // Inserting the offline banner here moves a second stationary click off the switch.
    if (left === 'held') expect.soft(screen.queryByText(/action pending/)).toBeNull()
    if (left === 'left by an earlier version') {
        const [job] = queue.pendingMutations()
        localStorage.setItem(`pancake:offline-mutation:v1:manager:${job.id}`, JSON.stringify({ ...job, body: JSON.stringify({
            p_kind: 'notifications', p_settings: { userId: 'manager', tradeEnabled: true, waiverEnabled: true, draftEnabled: true, activityEnabled: true, events: { trade_offered: false } },
        }) }))
    }
    if (left.includes('reload') || left === 'left by an earlier version') {
        view.unmount()
        queue = await start()
        device.onLine = true
        await open('alerts', true)
        await act(async () => { await Promise.resolve() })
    }
    const alert = sent[0].id
    expect.soft(sent.every(request => request.id === alert)).toBe(true)
    sent.length = 0
    const { apiPost } = await import('@/lib/shared/api')
    const actions = ['snake-pick', 'nominate', 'rookie-selection']
    const results = Promise.allSettled(actions.map(action => apiPost(`/draft/room/${action}`, { memberId: 'member', playerId: 'player' })))
    await act(async () => { await Promise.resolve() })
    expect.soft(sent.map(r => r.path.split('/').at(-1)).sort()).toEqual(actions.sort())
    expect.soft(queue.pendingMutations().map(job => job.id)).toEqual([alert])
    expect.soft(queue.hasBlockingMutations()).toBe(true)
    let team!: Promise<unknown>
    act(() => {
        team = queue.queueMutation({ accountId: 'manager', transport: 'rpc', leagueId: null, rowIds: ['member'],
            path: '/rest/v1/rpc/save_client_settings_atomic', body: JSON.stringify({ p_kind: 'team', p_settings: { memberId: 'member', teamName: 'Owls' } }) })
    })
    expect.soft(screen.queryByText('1 action pending')).not.toBeNull()
    await expect(apiPost('/draft/room/rookie-selection', { memberId: 'member', playerId: 'player' })).rejects.toThrow(/pending action/)
    await act(async () => { save.resolve(Response.json({ ok: true })); await team })
    expect((await results).every(result => result.status === 'fulfilled')).toBe(true)
    await act(async () => firstPage.resolve(Response.json({ ok: true })))
})

// Work saved offline goes out in two lines on reconnecting. Neither waits for the other's reply, and each keeps its own order.
it.each(['alert', 'removal'])('sends the other line while a reconnecting %s is held', async slow => {
    let queue = await start()
    const remove = 'Remove 2027 Round 1 pick from trade block'
    const alerts = async () => {
        const view = await open('alerts')
        await act(async () => { tap(offer); tap(counter) })
        view.unmount()
    }
    if (slow === 'alert') await alerts()
    const block = await open('block')
    await act(async () => { tap(remove); tap(list(2)) })
    block.unmount()
    if (slow === 'removal') await alerts()
    const isAlert = ({ path }: { path: string }) => path.endsWith('save_client_settings_atomic')
    const line = (alert: boolean) => sent.filter(request => isAlert(request) === alert).map(request => request.id)
    const [alertIds, blockIds] = [true, false].map(alert => queue.pendingMutations().filter(job => isAlert(job) === alert).map(job => job.id))
    expect([alertIds.length, blockIds.length]).toEqual([2, 2])

    queue = await start()
    const reply = Promise.withResolvers<Response>()
    device.reply.mockImplementation(async (_id, body) => {
        const alert = body.p_kind === 'notification_patch'
        return alert === (slow === 'alert') ? (await reply.promise).clone() : Response.json({ ok: true, tradeBlockItemId: 'listing' })
    })
    await act(async () => {
        // The page left behind before the restart would answer an online event too.
        device.onLine = true
        void queue.replayMutations()
        await vi.waitFor(() => expect(line(slow !== 'alert')).toHaveLength(2))
    })
    expect(line(true)).toEqual(slow === 'alert' ? alertIds.slice(0, 1) : alertIds)
    expect(line(false)).toEqual(slow === 'alert' ? blockIds : blockIds.slice(0, 1))
    if (slow === 'alert') {
        const { apiPost } = await import('@/lib/shared/api')
        await apiPost('/draft/room/rookie-selection', { memberId: 'member', playerId: 'player' })
        expect(sent.at(-1)!.path).toMatch(/rookie-selection$/)
        sent.pop()
    }
    await act(async () => { reply.resolve(Response.json({ ok: true, tradeBlockItemId: 'listing' })); await queue.replayMutations() })
    expect(line(true)).toEqual(alertIds)
    expect(line(false)).toEqual(blockIds)
    expect(queue.pendingMutations()).toEqual([])
})

// Model the taps independently of the RPCs. The server recognizes duplicate request IDs, not switch values.
it.each(Array.from({ length: 18 }, (_, i) => i + 1))('orders generated alert visits and replies (seed %i)', async seed => {
    let state = seed
    const pick = (n: number) => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 12) % n
    const master = 'All notifications'
    const taps = Array.from({ length: 3 }, () => [master, master, master, offer, counter][pick(5)])
    const back = 1 + pick(2), disconnect = 1 + pick(2)
    const outcome = ['success', 'lost', '503', '409', 'network'][pick(5)]
    const restart = pick(4) === 0, quota = pick(3)
    if (pick(2)) taps.push(...Array.from({ length: 3 }, () => [master, offer, counter][pick(3)]))
    const initial = { masterEnabled: true, trade_offered: true, trade_countered: true }
    type Patch = { masterEnabled?: boolean; events?: Partial<typeof initial> }
    const project = (patches: Patch[]) => patches.reduce((row, { masterEnabled, events }) => ({
        ...row, masterEnabled: masterEnabled ?? row.masterEnabled, ...events,
    }), initial)
    const expected: Patch[] = []
    const receipts = new Map<string, Patch>()
    const stored = { ...initial }
    const held = Promise.withResolvers<void>()
    let queue = await start()
    device.onLine = true
    let view = await open('alerts', true)
    device.reply.mockImplementation(async (id, { p_settings: { userId: _user, ...patch } }) => {
        const first = sent.length === 1
        const commit = () => {
            if (receipts.has(id)) return
            if (patch.masterEnabled !== undefined) stored.masterEnabled = patch.masterEnabled
            Object.assign(stored, patch.events)
            receipts.set(id, patch)
        }
        if (first) {
            if (restart || outcome === 'lost') commit()
            await held.promise
            if (!restart && outcome === '409') return Response.json({ message: 'Refused change' }, { status: 409 })
            if (outcome === '503') return new Response(null, { status: 503 })
            if (outcome === 'lost' || outcome === 'network') throw new TypeError('Connection lost')
        }
        commit()
        return Response.json({ ok: true })
    })
    for (const [i, label] of taps.entries()) {
        if (i === back || i === 4) {
            view.unmount()
            profile = { ...profile }
            view = await open('alerts', true)
        }
        if (i === 3) {
            device.onLine = true
            act(() => { window.dispatchEvent(new Event('online')) })
        }
        if (i === disconnect || i === 5) {
            device.onLine = false
            act(() => { window.dispatchEvent(new Event('offline')) })
        }
        if (quota !== 0 && i === quota) {
            const storage = window.localStorage
            refuseWrite('masterEnabled')
            await act(async () => { tap(master) })
            vi.stubGlobal('localStorage', storage)
            expect.soft(screen.queryByText(/Could not save your pending action/)).not.toBeNull()
        }
        const before = project(expected)
        const choice = before.masterEnabled ? label : master
        const field = choice === offer ? 'trade_offered' : 'trade_countered'
        expected.push(choice === master ? { masterEnabled: !before.masterEnabled } : { events: { [field]: !before[field] } })
        await act(async () => { tap(choice) })
    }
    const ids = queue.pendingMutations().map(job => job.id)
    expect.soft(new Set(ids).size).toBe(taps.length)
    if (restart) {
        // The first commit's reply arrives only after the new page has replayed the same ID.
        view.unmount()
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner(null)
        session.clearSessionCaches(true)
        queue = await start()
        view = await open('alerts', true)
        expect.soft(checked(master)).toBe(String(project(expected).masterEnabled))
    } else await act(async () => held.resolve())
    device.onLine = true
    await act(async () => queue.replayMutations())
    if (restart) await act(async () => held.resolve())
    if (outcome === '409' && !restart) {
        expect.soft(screen.queryByLabelText('Discard saved action')).not.toBeNull()
        await act(async () => queue.discardMutation(ids.shift()!))
        expected.shift()
    }
    expect.soft([...receipts.values()]).toEqual(expected)
    expect.soft([...receipts.keys()]).toEqual(ids)
    expect.soft(sent.every(r => r.body.p_kind === 'notification_patch' && r.id)).toBe(true)
    expect.soft(queue.pendingMutations()).toEqual([])
    const last = project(expected)
    expect.soft(stored).toEqual(last)
    expect.soft([master, offer, counter].map(checked)).toEqual([
        last.masterEnabled, last.masterEnabled && last.trade_offered, last.masterEnabled && last.trade_countered,
    ].map(String))
    view.unmount()
})

// The reconnect read can start before either receipt and finish in between them.
it.each(['saved', 'refused', 'account changed'])('keeps only the waiting manager’s edits across an online event: %s', async result => {
    const queue = await start()
    const view = await open('alerts')
    const first = Promise.withResolvers<Response>(), second = Promise.withResolvers<Response>()
    device.reply.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const switches = () => [checked(offer), checked(counter), checked('Trades: Accepted')]
    tap(offer)
    tap(counter)
    await act(async () => {
        device.onLine = true
        window.dispatchEvent(new Event('online'))
    })
    expect(sent).toHaveLength(1)
    expect.soft(switches()).toEqual(['false', 'false', 'true'])
    // A different device turned off Accepted. The reconnect read started before our first receipt.
    const older = { ...profile, preferences: { ...profile.preferences, events: { trade_accepted: false } } }
    const late = Promise.withResolvers<Response>()
    const { readScreenView } = await import('@/lib/cache/screen-cache')
    device.read.mockReturnValueOnce(late.promise).mockImplementation(() => Response.json({ ...profile,
        preferences: { ...profile.preferences, events: { trade_accepted: false, trade_offered: false } },
    }))
    const refresh = readScreenView({ accountId: device.owner, screen: 'profile' })
    await act(async () => { await Promise.resolve() })
    expect(device.read).toHaveBeenCalledOnce()
    await act(async () => first.resolve(Response.json({ ok: true })))
    expect(sent).toHaveLength(2)
    await act(async () => { late.resolve(Response.json(older)); await refresh })
    expect.soft(switches()).toEqual(['false', 'false', 'false'])
    if (result === 'account changed') {
        device.owner = 'other'
        const session = await import('@/lib/session-cache-registry')
        act(() => session.setSessionOwner(device.owner))
        view.replaceProfile({ ...profile, profile: { id: 'other' } })
        expect.soft(switches()).toEqual(['true', 'true', 'true'])
    }
    await act(async () => {
        second.resolve(result === 'refused' ? Response.json({ message: 'Not saved' }, { status: 409 }) : Response.json({ ok: true }))
        await queue.replayMutations()
    })
    if (result === 'account changed') expect(switches()).toEqual(['true', 'true', 'true'])
    else {
        expect(switches()).toEqual(['false', String(result === 'refused'), 'false'])
        await act(async () => { device.onLine = false; window.dispatchEvent(new Event('offline')) })
        expect(switches()).toEqual(['false', String(result === 'refused'), 'false'])
        await act(async () => { device.onLine = true; window.dispatchEvent(new Event('online')) })
        view.replaceProfile({ ...profile, preferences: { ...profile.preferences, events: { trade_countered: false } } })
        expect(switches()).toEqual(['true', 'false', 'true'])
    }
})

// A reload can discard an unfinished SDK lookup. It must not own a switch edit.
it.each(['after restart', 'without restart'])('keeps both offline alert opt-outs in order %s', async mode => {
    const token = Promise.withResolvers<string>()
    let queue = await start('manager', token.promise)
    const view = await open('alerts')
    tap(offer)
    tap('All notifications')
    expect(checked('All notifications')).toBe('false')
    const requests = queue.pendingMutations().map(job => job.id)
    expect.soft(requests).toHaveLength(2)
    expect(sent).toEqual([])
    const { isPwaUpdateHeld } = await import('@/lib/pwa-update-guard')
    expect.soft(isPwaUpdateHeld()).toBe(false)
    if (mode === 'after restart') {
        view.unmount()
        const other = await start('other')
        device.onLine = true
        await other.replayMutations()
        expect(sent).toEqual([])
        device.onLine = false
        queue = await start()
    } else token.resolve('fixture')
    device.onLine = true
    await act(async () => queue.replayMutations())
    expect(sent.map(({ path, body }) => [path, body])).toEqual([
        ['/rest/v1/rpc/save_client_settings_atomic', { p_kind: 'notification_patch', p_settings: { userId: 'manager', events: { trade_offered: false } } }],
        ['/rest/v1/rpc/save_client_settings_atomic', { p_kind: 'notification_patch', p_settings: { userId: 'manager', masterEnabled: false } }],
    ])
    expect(sent.map(request => request.id)).toEqual(requests)
    expect(queue.pendingMutations()).toEqual([])
})

it('never hands an alert edit to the account that finishes a delayed token lookup', async () => {
    const token = Promise.withResolvers<string>()
    const queue = await start('manager', token.promise)
    const session = await import('@/lib/session-cache-registry')
    const view = await open('alerts')
    await act(async () => { tap(offer) })
    view.unmount()
    device.owner = 'other'
    session.setSessionOwner(device.owner)
    await act(async () => token.resolve('other-token'))
    expect(queue.pendingMutations()).toEqual([])
    device.onLine = true
    await queue.replayMutations()
    expect(sent).toEqual([])
    expect(queue.pendingMutations('manager')).toHaveLength(1)
})

it('forgets held online taps at sign-out before dispatch, even after the same account signs back in', async () => {
    const token = Promise.withResolvers<string>()
    const queue = await start('manager', token.promise)
    const { clearPersistentCaches } = await import('@/lib/persistent-cache')
    const { setSessionOwner } = await import('@/lib/session-cache-registry')
    device.onLine = true
    const view = await open('alerts')
    await act(async () => { tap(offer); tap(counter) })
    expect.soft(queue.pendingMutations()).toHaveLength(2)
    view.unmount()
    clearPersistentCaches()
    setSessionOwner(null)
    setSessionOwner('manager')
    token.resolve('fixture')
    await queue.replayMutations()
    const restored = await start()
    await restored.replayMutations()
    expect(restored.pendingMutations()).toEqual([])
    expect(sent).toEqual([])
})

it.each(['trade_offered', 'trade_countered'])('does not show or cache a refused %s alongside the other saved opt-out', async refused => {
    const queue = await start()
    const view = await open('alerts')
    refuseWrite(refused)
    const wanted = refused === 'trade_offered' ? 'trade_countered' : 'trade_offered'
    const positions = () => [checked(offer), checked(counter)]
    const expected = refused === 'trade_offered' ? ['true', 'false'] : ['false', 'true']
    await act(async () => { tap(offer); tap(counter) })
    expect.soft(queue.pendingMutations()).toHaveLength(1)
    expect.soft(positions()).toEqual(expected)
    expect.soft(screen.queryByText(/Could not save your pending action/)).not.toBeNull()
    device.onLine = true
    await act(async () => queue.replayMutations())
    expect(sent.map(request => request.body.p_settings)).toEqual([{ userId: 'manager', events: { [wanted]: false } }])
    view.unmount()
    await open('alerts')
    expect(positions()).toEqual(expected)
})

// Sharing a cached profile does not make an earlier optimistic switch part of a later receipt.
it.each(['refused after close', 'discarded after close', 'refused while open'])('keeps only the confirmed alert fields when the first edit is %s', async mode => {
    const queue = await start()
    const view = await open('alerts')
    tap(offer)
    tap(counter)
    const [first, second] = queue.pendingMutations()
    if (mode !== 'refused while open') view.unmount()
    if (mode === 'discarded after close') queue.discardMutation(first.id)
    else device.rejectOffer = true
    device.onLine = true
    await act(async () => queue.replayMutations())
    expect(sent.map(request => request.id)).toEqual(device.rejectOffer ? [first.id, second.id] : [second.id])
    if (device.rejectOffer) {
        expect(queue.pendingMutations()).toMatchObject([{ id: first.id, permanent: true }])
        await act(async () => queue.discardMutation(first.id))
    }
    if (mode !== 'refused while open') await open('alerts')
    expect([checked(offer), checked(counter)]).toEqual(['true', 'false'])
})

it('keeps both confirmed fields when a pre-save profile replaces the cache during replay', async () => {
    const queue = await start()
    const view = await open('alerts')
    tap(offer)
    tap(counter)
    profile = { ...profile }
    view.replaceProfile(profile)
    device.onLine = true
    await act(async () => queue.replayMutations())
    expect([checked(offer), checked(counter)]).toEqual(['false', 'false'])
    view.unmount()
    await open('alerts')
    expect([checked(offer), checked(counter)]).toEqual(['false', 'false'])
})

it.each(['saved', 'refused', 'membership changed'])('releases only the originating Trade Block row when a hidden write is %s', async mode => {
    await start()
    device.onLine = true
    const told = vi.fn()
    vi.stubGlobal('alert', told)
    const reply = Promise.withResolvers<Response>()
    vi.stubGlobal('fetch', () => reply.promise)
    const { useTradeBlock } = await import('@/hooks/use-trade-block')
    let actions!: ReturnType<typeof useTradeBlock>
    function Block({ team }: { team: string }) {
        actions = useTradeBlock(team, `league-${team}`)
        return null
    }
    const show = (team: string, hidden = false) => <Activity mode={hidden ? 'hidden' : 'visible'}><Block team={team} /></Activity>
    const view = render(show('member'))
    let saving!: Promise<unknown>
    await act(async () => { saving = mode === 'saved' ? actions.addPick(pick('own', 2)) : actions.setNote(listing, 'Seeking a center') })
    expect(actions.busyId).toBe(mode === 'saved' ? 'own' : 'listing')
    if (mode === 'membership changed') {
        view.rerender(show('second'))
        expect.soft(actions.busyId).toBeNull()
    } else view.rerender(show('member', true))
    await act(async () => {
        reply.resolve(mode === 'refused' ? Response.json({ message: 'No longer listed' }, { status: 409 }) : Response.json({ tradeBlockItemId: 'listing' }))
        await saving
    })
    view.rerender(show('member'))
    expect(actions.busyId).toBeNull()
    expect(actions.actionError).toBeNull()
    expect(told.mock.calls).toEqual(mode === 'refused' ? [[expect.stringContaining('No longer listed')]] : [])
})

it('shows a refused second listing immediately and keeps both original rows in place', async () => {
    const queue = await start()
    await open('block')
    const first = screen.getByLabelText<HTMLButtonElement>(list(2)), second = screen.getByLabelText<HTMLButtonElement>(list(3))
    refuseWrite('acquired')
    await act(async () => { tap(list(2)); tap(list(3)) })
    expect(queue.pendingMutations()).toHaveLength(1)
    expect(first.disabled).toBe(true)
    expect(second.disabled).toBe(false)
    expect(screen.getByText(/Trade Block change not saved/i)).toBeTruthy()
    expect(screen.getByLabelText(list(2))).toBe(first)
    expect(screen.getByLabelText(list(3))).toBe(second)
    expect(sent).toEqual([])
})

it('disables each pending pick and replays only the two distinct submissions with their original IDs', async () => {
    let queue = await start()
    const view = await open('block')
    await act(async () => { tap(list(2)); tap(list(3)) })
    const requests = queue.pendingMutations().map(job => job.id)
    expect.soft(screen.getByLabelText<HTMLButtonElement>(list(3)).disabled).toBe(true)
    tap(list(3))
    view.unmount()
    const other = await start('other')
    device.onLine = true
    await other.replayMutations()
    expect(sent).toEqual([])
    device.onLine = false
    queue = await start()
    device.onLine = true
    await queue.replayMutations()
    expect(sent.map(({ path, body }) => [path.split('/').slice(-2).join('/'), body.pickId])).toEqual([
        ['trades/block', 'own'], ['trades/block', 'acquired'],
    ])
    expect(sent.map(request => request.id)).toEqual(requests)
    expect(queue.pendingMutations()).toEqual([])
})

// A note is an upsert, so retrying it after a successful Remove would recreate the listing.
it.each(['behind another pick', 'alone'])('blocks removal during a pending or retryable note save %s', async mode => {
    let queue = await start()
    const { useTradeBlock } = await import('@/hooks/use-trade-block')
    const { result, unmount } = renderHook(() => useTradeBlock('member', 'league'))
    await act(async () => {
        const actions = result.current
        if (mode === 'behind another pick') void actions.addPick(pick('own', 2))
        void actions.setNote(listing, 'Looking for a center')
        if (mode === 'behind another pick') void actions.removeItem(listing)
    })
    unmount()
    queue = await start()
    queue.pendingMutations()
    await open('block')
    const remove = 'Remove 2027 Round 1 pick from trade block'
    const button = () => screen.getByLabelText<HTMLButtonElement>(remove)
    expect.soft(button().disabled).toBe(true)
    device.onLine = device.rejectNote = true
    await act(async () => queue.replayMutations())
    const [failed] = queue.pendingMutations()
    expect(failed).toMatchObject({ status: 'failed', path: '/trades/block' })
    expect.soft(button().disabled).toBe(true)
    await act(async () => { tap(remove) })
    device.rejectNote = false
    await act(async () => { queue.retryMutation(failed.id); await queue.replayMutations() })
    expect(button().disabled).toBe(false)
    await act(async () => { tap(remove) })
    expect(sent.map(request => request.body.note ?? request.body.pickId ?? request.path.split('/').at(-1))).toEqual([
        ...mode === 'behind another pick' ? ['own'] : [], 'Looking for a center', 'Looking for a center', 'remove',
    ])
    expect(queue.pendingMutations()).toEqual([])
})
