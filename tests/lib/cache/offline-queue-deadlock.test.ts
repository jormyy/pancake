import type { Confirmed } from '@/lib/confirmed-action'
import { enumerableStorage } from '../../helpers/enumerable-storage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const supabaseState = vi.hoisted(() => ({
    session: { user: { id: 'user-1' }, access_token: 'token-1' } as { user: { id: string }; access_token: string } | null,
    refreshScreenVersions: vi.fn(async () => {}),
    invalidateScreenViews: vi.fn(),
}))

vi.mock('@/lib/supabase', () => ({
    supabase: {
        auth: {
            getSession: vi.fn(async () => ({ data: { session: supabaseState.session }, error: null })),
        },
    },
}))

vi.mock('@/lib/cache/screen-cache', () => ({
    refreshScreenVersions: supabaseState.refreshScreenVersions,
    invalidateScreenViews: supabaseState.invalidateScreenViews,
    invalidateScreenView: vi.fn(),
}))

const values = new Map<string, string>()
let online = false
const storage = enumerableStorage({
    get length() { return values.size },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => { values.set(name, value) },
    removeItem: (name: string) => { values.delete(name) },
}, () => [...values.keys()])

beforeEach(() => {
    vi.resetModules()
    values.clear()
    online = false
    supabaseState.session = { user: { id: 'user-1' }, access_token: 'token-1' }
    supabaseState.refreshScreenVersions.mockReset().mockResolvedValue(undefined)
    supabaseState.invalidateScreenViews.mockReset()
    vi.stubGlobal('navigator', { get onLine() { return online } })
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search: '' }, localStorage: storage }))
})

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe('offline queue permanent 4xx classification and cross-league isolation', () => {
    it('preserves HTTP 409 from RPC replay so permanent 4xx does not block later same-league or other-league writes', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { queuedRpcFetch } = await import('@/lib/cache/rpc-queue')
        const { isPwaUpdateHeld } = await import('@/lib/pwa-update-guard')
        const { withPwaMutation } = await import('@/lib/shared/pwa-mutation')
        const { apiPost } = await import('@/lib/shared/api')

        const rpcCalls: { path: string; body: Record<string, unknown> }[] = []
        const rpcFetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(input instanceof Request ? input.url : input.toString())
            const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
            rpcCalls.push({ path: url.pathname, body })
            if (url.pathname.endsWith('/add_free_agent_atomic')) {
                return new Response(JSON.stringify({ code: '23505', message: 'This player is already on a roster.' }), {
                    status: 409,
                    headers: { 'content-type': 'application/json' },
                })
            }
            return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
        })

        const apiCalls: string[] = []
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            apiCalls.push(input instanceof Request ? input.url : input.toString())
            return Response.json({ ok: true, tradeId: 'trade-b' })
        }))

        const rpcFetch = queuedRpcFetch(rpcFetcher as unknown as typeof fetch, 'https://example.supabase.co', 'anon-key')

        const offlineAdd = withPwaMutation('addFreeAgent', () =>
            rpcFetch('https://example.supabase.co/rest/v1/rpc/add_free_agent_atomic', {
                method: 'POST',
                body: JSON.stringify({ p_league_id: 'league-A', p_player_id: 'player-1' }),
            }),
        )
        const offlineRejection = expect(offlineAdd).rejects.toMatchObject({
            message: 'This player is already on a roster.',
            status: 409,
            code: '23505',
        })
        await Promise.resolve()
        expect(queue.pendingMutations('user-1')).toHaveLength(1)
        expect(isPwaUpdateHeld()).toBe(false)

        online = true
        await queue.replayMutations()
        await offlineRejection
        expect(isPwaUpdateHeld()).toBe(false)
        expect(queue.pendingMutations('user-1')).toEqual([
            expect.objectContaining({
                leagueId: 'league-A',
                status: 'failed',
                permanent: true,
                error: 'This player is already on a roster.',
            }),
        ])

        const leagueBLineup = await withPwaMutation('setPlayerSlotMoves', () =>
            rpcFetch('https://example.supabase.co/rest/v1/rpc/set_player_slot_moves_atomic', {
                method: 'POST',
                body: JSON.stringify({ p_league_id: 'league-B', p_moves: [] }),
            }),
        )
        expect(leagueBLineup.ok).toBe(true)

        const leagueBTrade = await apiPost('/trades/propose', { leagueId: 'league-B' })
        expect(leagueBTrade).toEqual({ ok: true, tradeId: 'trade-b' })

        const leagueALineup = await withPwaMutation('setPlayerSlotMoves', () =>
            rpcFetch('https://example.supabase.co/rest/v1/rpc/set_player_slot_moves_atomic', {
                method: 'POST',
                body: JSON.stringify({ p_league_id: 'league-A', p_moves: [] }),
            }),
        )
        expect(leagueALineup.ok).toBe(true)
        expect(rpcCalls.map(call => `${call.path}:${String(call.body.p_league_id)}`)).toEqual([
            '/rest/v1/rpc/add_free_agent_atomic:league-A',
            '/rest/v1/rpc/set_player_slot_moves_atomic:league-B',
            '/rest/v1/rpc/set_player_slot_moves_atomic:league-A',
        ])
        expect(apiCalls).toHaveLength(1)
        expect(isPwaUpdateHeld()).toBe(false)
    })

    it('unblocks queued offline same-league writes behind a permanent 4xx rejection on reconnect', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { RequestError } = await import('@/lib/shared/errors')

        const sent: string[] = []
        queue.configureMutationReplay(async job => {
            sent.push(job.path)
            if (job.path === '/first-409') throw new RequestError('Conflict', { status: 409 })
            return 'saved'
        })

        const first = queue.queueMutation({ accountId: 'user-1', leagueId: 'league-A', rowIds: ['r1'], path: '/first-409', body: '{}' })
        const second = queue.queueMutation({ accountId: 'user-1', leagueId: 'league-A', rowIds: ['r2'], path: '/second-ok', body: '{}' })
        const firstRejection = expect(first).rejects.toMatchObject({ message: 'Conflict', status: 409 })

        online = true
        await queue.replayMutations()
        await firstRejection
        await expect(second).resolves.toBe('saved')
        expect(sent).toEqual(['/first-409', '/second-ok'])
        expect(queue.pendingMutations('user-1')).toEqual([
            expect.objectContaining({ path: '/first-409', status: 'failed', permanent: true }),
        ])
    })

    it.each<{ status: number; code?: string }>([{ status: 400 }, { status: 403 }, { status: 404 }, { status: 409 }, { status: 422 }, { status: 500, code: 'P0002' }])('classifies %j as permanent while keeping 401/408/429/503 retryable', async ({ status, code }) => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { RequestError } = await import('@/lib/shared/errors')

        queue.configureMutationReplay(async () => { throw new RequestError(`HTTP ${status}`, { status, code }) })
        const req = queue.queueMutation({ accountId: 'user-1', leagueId: 'league-A', rowIds: [], path: `/status-${status}`, body: '{}' })
        const rejection = expect(req).rejects.toThrow(`HTTP ${status}`)
        online = true
        await queue.replayMutations()
        await rejection
        expect(queue.pendingMutations('user-1')[0]).toMatchObject({ status: 'failed', permanent: true })
        expect(queue.hasBlockingMutations('user-1', 'league-A')).toBe(false)
    })

    it.each([401, 408, 429, 500, 503])('keeps HTTP %i retryable and same-league blocking without blocking other leagues', async status => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { RequestError } = await import('@/lib/shared/errors')

        const sent: string[] = []
        queue.configureMutationReplay(async job => {
            sent.push(job.path)
            if (job.path === '/league-a-1') throw new RequestError(`HTTP ${status}`, { status })
            return `ok:${job.path}`
        })

        const a1 = queue.queueMutation({ accountId: 'user-1', leagueId: 'league-A', rowIds: [], path: '/league-a-1', body: '{}' })
        const a2 = queue.queueMutation({ accountId: 'user-1', leagueId: 'league-A', rowIds: [], path: '/league-a-2', body: '{}' })
        const b1 = queue.queueMutation({ accountId: 'user-1', leagueId: 'league-B', rowIds: [], path: '/league-b-1', body: '{}' })
        const a1Rejection = expect(a1).rejects.toThrow(`HTTP ${status}`)

        online = true
        await queue.replayMutations()
        await a1Rejection
        await expect(b1).resolves.toBe('ok:/league-b-1')

        expect(sent).toEqual(['/league-a-1', '/league-b-1'])
        expect(queue.hasBlockingMutations('user-1', 'league-A')).toBe(true)
        expect(queue.hasBlockingMutations('user-1', 'league-B')).toBe(false)
        expect(queue.pendingMutations('user-1').map(job => `${job.path}:${job.status}`)).toEqual([
            '/league-a-1:failed',
            '/league-a-2:pending',
        ])
        expect(queue.pendingMutations('user-1')[0].permanent).toBeUndefined()

        queue.discardMutation(queue.pendingMutations('user-1')[0].id)
        await expect(a2).resolves.toBe('ok:/league-a-2')
        expect(sent).toEqual(['/league-a-1', '/league-b-1', '/league-a-2'])
        expect(queue.pendingMutations('user-1')).toEqual([])
    })

    it('sends a live bid in B during a failed cancellation in A, without reordering A or changing payloads', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { cancelWaiverClaim, editWaiverClaim, reorderWaiverClaim } = await import('@/lib/waivers')
        const { placeBid } = await import('@/lib/draft')
        const calls: { path: string; id: string | null; body: Record<string, unknown> }[] = []
        let failing = true
        vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
            const path = new URL(url).pathname.split('/api')[1]
            calls.push({ path, id: new Headers(init.headers).get('x-request-id'), body: JSON.parse(String(init.body)) })
            if (failing && path.endsWith('/cancel')) return Response.json({ error: 'Unavailable' }, { status: 503 })
            return Response.json({ ok: true, claimOrder: 2 })
        })
        const cancellation = cancelWaiverClaim('claim' as Confirmed<'cancel'>, 'member-A', 'A')
        const rejection = expect(cancellation).rejects.toMatchObject({ status: 503 })
        const originalId = queue.pendingMutations()[0].id
        online = true
        await queue.replayMutations()
        await rejection
        const bid = placeBid('draft-B', 'member-B', 'nomination', 12, true, 'B')
        expect(queue.pendingMutations().map(job => job.path)).toEqual(['/waivers/claims/claim/cancel'])
        await bid
        expect(calls[2]).toEqual({ path: '/draft/draft-B/bid', id: expect.stringMatching(/^[0-9a-f-]{36}$/),
            body: { memberId: 'member-B', nominationId: 'nomination', amount: 12, toTaxi: true, requestId: calls[2].id } })
        expect(queue.pendingMutations()).toEqual([expect.objectContaining({ id: originalId, status: 'failed', leagueId: 'A' })])
        const edit = editWaiverClaim('other', 'member-A', { dropPlayerId: null, bidAmount: 8 }, 'A')
        const reorder = reorderWaiverClaim('other', 'member-A', 'up', 'A')
        const blockedBid = placeBid('draft-A', 'member-A', 'nomination', 10, false, 'A')
        expect(queue.pendingMutations().map(job => [job.leagueId, job.status])).toEqual([['A', 'failed'], ['A', 'pending'], ['A', 'pending']])
        await expect(blockedBid).rejects.toThrow(/pending action/i)
        expect(calls).toHaveLength(3)
        failing = false
        queue.retryMutation(originalId)
        await queue.replayMutations()
        await edit
        await expect(reorder).resolves.toBe(2)
        expect(calls.map(call => call.path)).toEqual([
            '/waivers/claims/claim/cancel', '/waivers/claims/claim/cancel', '/draft/draft-B/bid',
            '/waivers/claims/claim/cancel', '/waivers/claims/other/edit', '/waivers/claims/other/reorder',
        ])
        for (const call of calls) {
            expect(call.body).not.toHaveProperty('leagueId')
            expect(call.body.requestId).toBe(call.id)
            if (call.path.endsWith('/cancel')) expect(call.body).toEqual({ memberId: 'member-A', requestId: originalId })
        }
        expect(queue.pendingMutations()).toEqual([])
    })

    it('replays a full edit then retries only the bid with the queued request ID', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { editWaiverClaim, editWaiverBid } = await import('@/lib/waivers')
        const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ ok: true }))
            .mockRejectedValueOnce(new TypeError('Lost response')).mockResolvedValueOnce(Response.json({ ok: true }))
        vi.stubGlobal('fetch', send)
        const selection = { dropPlayerId: 'new-drop', bidAmount: 3, toIr: false, toTaxi: false }
        const edit = editWaiverClaim('claim', 'member', selection, 'league')
        const bid = editWaiverBid('claim', 'member', 7, 'league')
        const jobs = queue.pendingMutations('user-1')
        expect(jobs.map(job => [job.leagueId, job.memberId, job.path])).toEqual([
            ['league', 'member', '/waivers/claims/claim/edit'], ['league', 'member', '/waivers/claims/claim/bid'],
        ])
        expect(send).not.toHaveBeenCalled()
        online = true
        await queue.replayMutations()
        await Promise.all([edit, bid])
        const amount = { memberId: 'member', bidAmount: 7, requestId: jobs[1].id }
        expect(send.mock.calls.map(([url, init]) => [new URL(String(url)).pathname.split('/').at(-1),
            new Headers(init?.headers).get('x-request-id'), JSON.parse(String(init?.body))])).toEqual([
            ['edit', jobs[0].id, { memberId: 'member', ...selection, requestId: jobs[0].id }],
            ['bid', jobs[1].id, amount], ['bid', jobs[1].id, amount],
        ])
        expect(queue.pendingMutations('user-1')).toEqual([])
    })

    it('keeps same-member writes behind an unscoped cancellation saved before upgrade', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { apiPost } = await import('@/lib/shared/api')
        const { editWaiverClaim } = await import('@/lib/waivers')
        const { placeBid } = await import('@/lib/draft')
        const sent: string[] = []
        vi.stubGlobal('fetch', async (url: string) => {
            sent.push(new URL(url).pathname.split('/api')[1])
            if (url.endsWith('/cancel')) return Response.json({ error: 'Try again' }, { status: 429 })
            return Response.json({ ok: true })
        })
        const old = apiPost('/waivers/claims/old/cancel', { memberId: 'member-A' })
        const rejected = expect(old).rejects.toMatchObject({ status: 429 })
        const id = queue.pendingMutations()[0].id
        online = true
        await queue.replayMutations()
        await rejected
        await expect(placeBid('draft-A', 'member-A', 'nomination', 8, false, 'A')).rejects.toThrow(/pending action/i)
        const edit = editWaiverClaim('new', 'member-A', { dropPlayerId: null }, 'A')
        await queue.replayMutations()
        await placeBid('draft-B', 'member-B', 'nomination', 8, false, 'B')
        expect(sent).toEqual(['/waivers/claims/old/cancel', '/draft/draft-B/bid'])
        queue.discardMutation(id)
        await edit
        expect(sent).toEqual(['/waivers/claims/old/cancel', '/draft/draft-B/bid', '/waivers/claims/new/edit'])
    })

    it('rejects an offline live bid without saving it and never sends it on reconnect', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { placeBid } = await import('@/lib/draft')
        const send = vi.fn(async () => Response.json({ ok: true }))
        vi.stubGlobal('fetch', send)
        const bid = placeBid('draft', 'member', 'nomination', 12, false, 'league')
        expect(queue.pendingMutations()).toEqual([])
        await expect(bid).rejects.toThrow('Connect to the internet')
        online = true
        await queue.replayMutations()
        expect(send).not.toHaveBeenCalled()
    })

    it('never replays a bid stored by a previous client after the nomination has expired', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        await import('@/lib/shared/api')
        const send = vi.fn(async () => Response.json({ ok: true }))
        vi.stubGlobal('fetch', send)
        const id = crypto.randomUUID()
        values.set('pancake:offline-mutations:v1', JSON.stringify([{
            id, accountId: 'user-1', leagueId: null, rowIds: [], path: '/draft/old/bid', status: 'pending',
            body: JSON.stringify({ memberId: 'member', nominationId: 'old', amount: 5, requestId: id }), createdAt: Date.now() - 86_400_000,
        }]))
        online = true
        await queue.replayMutations()
        expect(send).not.toHaveBeenCalled()
        expect(queue.pendingMutations()).toEqual([expect.objectContaining({ id, permanent: true, status: 'failed' })])
        queue.retryMutation(id)
        await queue.replayMutations()
        expect(send).not.toHaveBeenCalled()
        expect(queue.hasBlockingMutations()).toBe(false)
    })

    it('requires a new online action to delete a mock room after a disconnect', async () => {
        const { setSessionOwner } = await import('@/lib/session-cache-registry')
        setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { deleteMockDraftRoom } = await import('@/lib/mockDraftRooms')
        const send = vi.fn<typeof fetch>(async () => Response.json({ ok: true }))
        vi.stubGlobal('fetch', send)

        const offline = deleteMockDraftRoom('room', 'member')
        expect(queue.pendingMutations()).toEqual([])
        await expect(offline).rejects.toThrow('Connect to the internet')
        online = true
        await queue.replayMutations()
        expect(send).not.toHaveBeenCalled()

        await deleteMockDraftRoom('room', 'member')
        expect(send).toHaveBeenCalledOnce()
        const [url, init] = send.mock.calls[0]
        expect(url).toMatch(/\/draft\/room\/delete-mock-room$/)
        expect(JSON.parse(String(init?.body))).toEqual({
            memberId: 'member', requestId: new Headers(init?.headers).get('x-request-id'),
        })
    })

    it.each(['pending', 'failed'])('retires a %s mock delete from an older client without blocking the next join', async status => {
        const { setSessionOwner } = await import('@/lib/session-cache-registry')
        setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { joinMockDraftRoom } = await import('@/lib/mockDraftRooms')
        const send = vi.fn<typeof fetch>(async () => Response.json({ ok: true }))
        vi.stubGlobal('fetch', send)
        const id = crypto.randomUUID()
        values.set('pancake:offline-mutations:v1', JSON.stringify([{
            id, accountId: 'user-1', leagueId: null, rowIds: ['member-A', 'old'], status,
            path: '/draft/old/delete-mock-room', body: JSON.stringify({ memberId: 'member-A', requestId: id }),
            createdAt: Date.now() - 60_000, error: status === 'failed' ? 'Unavailable' : null,
        }]))
        const joined = joinMockDraftRoom('other', 'member-B')
        online = true
        if (status === 'failed') queue.retryMutation(id)
        await queue.replayMutations()
        await joined
        expect(queue.pendingMutations()).toEqual([
            expect.objectContaining({ id, status: 'failed', permanent: true, error: expect.stringMatching(/mock room/i) }),
        ])
        expect(queue.hasBlockingMutations()).toBe(false)
        queue.retryMutation(id)
        await queue.replayMutations()
        expect(send).toHaveBeenCalledOnce()
        expect(send.mock.calls[0][0]).toMatch(/\/draft\/other\/join-mock-room$/)
        queue.discardMutation(id)
        expect(queue.pendingMutations()).toEqual([])
    })

    // A delayed start can run an unattended clock. A delayed vote can become a veto after promotion.
    const liveCommands = [
        { action: 'reset', path: '/draft/auction/reset', notice: 'To reset the draft, confirm again in the draft room.' },
        { action: 'stop', path: '/draft/rookie/stop', notice: 'To stop the draft, confirm again in the draft room.' },
        { action: 'pause', path: '/draft/auction/pause', notice: /pause.*draft/i },
        { action: 'resume', path: '/draft/rookie/resume', notice: /resume.*draft/i },
        { action: 'auction start', path: '/draft/start', notice: /start.*draft/i, body: { leagueId: 'A', nominationOrderMode: 'user_nominated', isMock: false } },
        { action: 'rookie start', path: '/draft/start-rookie', notice: /start.*draft/i, body: { leagueId: 'A', isMock: false } },
        { action: 'mock start', path: '/draft/mock/start-mock-room', notice: /start.*draft/i, body: { memberId: 'member' } },
        { action: 'commissioner pick', path: '/draft/rookie/commissioner-pick', notice: /board/i, body: { memberId: 'other', playerId: 'prospect', toTaxi: false } },
        { action: 'nomination', path: '/draft/auction/nominate', notice: /nominat/i, body: { memberId: 'member', playerId: 'player' } },
        { action: 'veto', path: '/trades/offer/veto', notice: /veto.*trade/i, body: { memberId: 'member' } },
    ] as const
    type LiveCommand = typeof liveCommands[number]
    const leagueOf = (row: LiveCommand) => 'body' in row && 'leagueId' in row.body ? row.body.leagueId : null

    async function command(row: LiveCommand) {
        const draft = await import('@/lib/draft')
        switch (row.action) {
            case 'reset': return () => draft.resetDraft('auction' as Confirmed<'reset'>)
            case 'stop': return () => draft.stopDraft('rookie' as Confirmed<'stop'>)
            case 'pause': return () => draft.pauseDraft('auction')
            case 'resume': return () => draft.resumeDraft('rookie')
            case 'auction start': return () => draft.startDraft(row.body.leagueId)
            case 'rookie start': {
                const { startRookieDraft } = await import('@/lib/rookieDraft')
                return () => startRookieDraft(row.body.leagueId)
            }
            case 'mock start': {
                const { startMockDraftRoom } = await import('@/lib/mockDraftRooms')
                return () => startMockDraftRoom('mock', row.body.memberId)
            }
            case 'commissioner pick': {
                const { commissionerSnakePick } = await import('@/lib/rookieDraft')
                return () => commissionerSnakePick('rookie', row.body.memberId, row.body.playerId)
            }
            case 'nomination': return () => draft.nominatePlayer('auction', row.body.memberId, row.body.playerId)
            case 'veto': {
                const { vetoTrade } = await import('@/lib/trades')
                return () => vetoTrade('offer' as Confirmed<'veto'>, row.body.memberId)
            }
        }
    }

    async function queuePredecessor(league: string | null) {
        if (!league) {
            const { joinMockDraftRoom } = await import('@/lib/mockDraftRooms')
            return () => joinMockDraftRoom('mock', 'member')
        }
        const { cancelWaiverClaim } = await import('@/lib/waivers')
        return () => cancelWaiverClaim('claim' as Confirmed<'cancel'>, 'member', league)
    }

    it.each(liveCommands)('does not queue $action behind a failed action', async (row) => {
        const { setSessionOwner } = await import('@/lib/session-cache-registry')
        setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const queueFirst = await queuePredecessor(leagueOf(row))
        const run = await command(row)
        const send = vi.fn<typeof fetch>(async () => Response.json({ error: 'Unavailable' }, { status: 503 }))
        vi.stubGlobal('fetch', send)
        const rejected = expect(queueFirst()).rejects.toMatchObject({
            status: 503,
        })
        online = true
        await queue.replayMutations()
        await rejected
        const [first] = queue.pendingMutations()
        expect(first.status).toBe('failed')
        expect(first.permanent).toBeFalsy()

        send.mockClear()
        const attempt = run()
        expect(queue.pendingMutations()).toEqual([first])
        await expect(attempt).rejects.toThrow(/pending action/i)
        queue.discardMutation(first.id)
        await queue.replayMutations()
        expect(send).not.toHaveBeenCalled()
        expect(queue.pendingMutations()).toEqual([])
    })

    it.each(liveCommands)('requires a fresh $action after a disconnect', async (row) => {
        const { setSessionOwner } = await import('@/lib/session-cache-registry')
        setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const run = await command(row)
        const send = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Connection lost'))
        vi.stubGlobal('fetch', send)
        const offline = run()
        expect(queue.pendingMutations()).toEqual([])
        await expect(offline).rejects.toThrow('Connect to the internet')
        online = true
        await queue.replayMutations()
        expect(send).not.toHaveBeenCalled()

        await expect(run()).rejects.toMatchObject({ code: 'unanswered' })
        // An idempotent transport retry with the same request ID is not a later queue replay.
        expect(new Set(send.mock.calls.map(([, init]) => new Headers(init?.headers).get('x-request-id'))).size).toBe(1)
        send.mockClear()
        send.mockResolvedValueOnce(Response.json({ ok: true, draft: {
            id: 'new', league_id: 'A', draft_type: row.action === 'rookie start' ? 'snake' : 'auction', status: 'in_progress',
        } }))
        await queue.replayMutations()
        expect(send).not.toHaveBeenCalled()
        await run()
        expect(send).toHaveBeenCalledOnce()
        expect(send).toHaveBeenLastCalledWith(
            expect.stringMatching(new RegExp(`${row.path}$`)),
            expect.objectContaining({ method: 'POST' }),
        )
        expect(queue.pendingMutations()).toEqual([])
    })

    const savedCommands = liveCommands.flatMap((command) =>
        ['pending', 'failed'].map((status) => ({ ...command, status })),
    )
    it.each(savedCommands)(
        'refuses a previously saved $status $action without losing the next mock join',
        async row => {
            const { status, path, notice } = row
            const { setSessionOwner } = await import('@/lib/session-cache-registry')
            setSessionOwner('user-1')
            const queue = await import('@/lib/cache/mutation-queue')
            const { joinMockDraftRoom } = await import('@/lib/mockDraftRooms')
            const send = vi.fn<typeof fetch>(async () => Response.json({ ok: true }))
            vi.stubGlobal('fetch', send)
            const id = crypto.randomUUID()
            values.set(
                'pancake:offline-mutations:v1',
                JSON.stringify([
                    {
                        id,
                        accountId: 'user-1',
                        leagueId: leagueOf(row),
                        rowIds: [],
                        path,
                        status,
                        body: JSON.stringify({ ...('body' in row ? row.body : {}), requestId: id }),
                        error: status === 'failed' ? 'Unavailable' : null,
                        createdAt: Date.now() - 86_400_000,
                    },
                ]),
            )
            const joined = joinMockDraftRoom('mock', 'member')
            online = true
            if (status === 'failed') queue.retryMutation(id)
            await queue.replayMutations()
            await joined
            expect(send).toHaveBeenCalledOnce()
            expect(send).toHaveBeenCalledWith(
                expect.stringMatching(/\/draft\/mock\/join-mock-room$/),
                expect.anything(),
            )
            expect(queue.pendingMutations()).toEqual([
                expect.objectContaining({
                    id,
                    permanent: true,
                    status: 'failed',
                    error: typeof notice === 'string' ? notice : expect.stringMatching(notice),
                }),
            ])
            expect(queue.hasBlockingMutations()).toBe(false)
            queue.retryMutation(id)
            await queue.replayMutations()
            queue.discardMutation(id)
            await queue.replayMutations()
            expect(send).toHaveBeenCalledOnce()
            expect(queue.pendingMutations()).toEqual([])
        },
    )

    it('rejects a bid if the active account changes during session lookup', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const { placeBid } = await import('@/lib/draft')
        const send = vi.fn(async () => Response.json({ ok: true }))
        vi.stubGlobal('fetch', send)
        online = true
        const bid = placeBid('draft', 'member', 'nomination', 12, false, 'league')
        session.setSessionOwner('user-2')
        await expect(bid).rejects.toThrow('account changed')
        expect(send).not.toHaveBeenCalled()
    })

    it('prevents cross-transport deadlock when an offline apiPost with leagueId=null gets HTTP 409', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { apiPost } = await import('@/lib/shared/api')
        const { queuedRpcFetch } = await import('@/lib/cache/rpc-queue')
        const { isPwaUpdateHeld } = await import('@/lib/pwa-update-guard')

        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Claim already processed.' }), {
            status: 409,
            headers: { 'content-type': 'application/json' },
        })))

        const rpcFetcher = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
        const rpcFetch = queuedRpcFetch(rpcFetcher as unknown as typeof fetch, 'https://example.supabase.co', 'anon-key')

        const cancel = apiPost('/waivers/claims/claim-1/cancel', { memberId: 'mem-1' })
        const cancelRejection = expect(cancel).rejects.toMatchObject({ message: 'Claim already processed.', status: 409 })
        expect(isPwaUpdateHeld()).toBe(false)

        online = true
        await queue.replayMutations()
        await cancelRejection
        expect(isPwaUpdateHeld()).toBe(false)

        const lineup = await rpcFetch('https://example.supabase.co/rest/v1/rpc/set_player_slot_moves_atomic', {
            method: 'POST',
            body: JSON.stringify({ p_league_id: 'league-B', p_moves: [] }),
        })
        expect(lineup.ok).toBe(true)
        expect(rpcFetcher).toHaveBeenCalledOnce()
    })

    it('releases queued RPC PWA hold without releasing an overlapping online PWA write hold', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const { queuedRpcFetch } = await import('@/lib/cache/rpc-queue')
        const { withPwaMutation } = await import('@/lib/shared/pwa-mutation')
        const { isPwaUpdateHeld } = await import('@/lib/pwa-update-guard')

        const rpcFetch = queuedRpcFetch(vi.fn() as unknown as typeof fetch, 'https://example.supabase.co', 'anon-key')
        let finishUpload!: () => void
        const upload = withPwaMutation('uploadAvatar', () => new Promise<void>(resolve => { finishUpload = resolve }))
        expect(isPwaUpdateHeld()).toBe(true)

        const queuedMove = withPwaMutation('setPlayerSlotMoves', () =>
            rpcFetch('https://example.supabase.co/rest/v1/rpc/set_player_slot_moves_atomic', {
                method: 'POST',
                body: JSON.stringify({ p_league_id: 'league-A', p_moves: [] }),
            }),
        )
        queuedMove.catch(() => {})
        await Promise.resolve()

        expect(isPwaUpdateHeld()).toBe(true)
        const holds = [...((window as Window & { __pancakePwaHolds?: Map<symbol, { reason: string }> }).__pancakePwaHolds?.values() ?? [])]
        expect(holds.map(h => h.reason)).toEqual(['uploadAvatar'])

        finishUpload()
        await upload
        expect(isPwaUpdateHeld()).toBe(false)
    })
})

describe('cross-tab-safe discardMutation', () => {
    it('writes a completion-proof tombstone so stale tabs and reloads cannot resurrect or resend discarded jobs', async () => {
        const { storageRace, records, completionPrefix, enqueue, start } = await import('../../helpers/mutation-storage-race')
        const race = storageRace()
        const tab1 = race.tab('A')
        const stale = race.tab('A')

        race.run(tab1, enqueue)
        race.run(stale, 'queue.pendingMutations()')
        race.run(tab1, 'queue.configureMutationReplay(async()=>{record();throw Object.assign(new Error("Already rostered"),{status:409})});' + start)
        expect(race.run(tab1, 'queue.pendingMutations()[0]')).toMatchObject({ status: 'failed', permanent: true, error: 'Already rostered' })

        race.run(tab1, 'queue.discardMutation(input.id)')
        const marker = completionPrefix + 'A:' + records[0].id
        expect(race.values.has(marker)).toBe(true)
        expect(race.values.has('pancake:offline-mutation:v1:A:' + records[0].id)).toBe(false)
        expect([...race.values.keys()].filter(name => name.includes('-failure:') || name.includes('-retry:'))).toEqual([])
        expect(race.run(tab1, 'queue.pendingMutations().length')).toBe(0)

        race.run(stale, start)
        expect(race.sends).toEqual(['A'])
        expect(race.run(stale, 'queue.pendingMutations().length')).toBe(0)

        const reloaded = race.tab('A')
        race.run(reloaded, start)
        expect(race.sends).toEqual(['A'])
        expect(race.run(reloaded, 'queue.pendingMutations().length')).toBe(0)
    })

    it('fails closed without dropping the job from memory when tombstone storage write fails', async () => {
        const { storageRace, records, completionPrefix, enqueue, start } = await import('../../helpers/mutation-storage-race')
        const race = storageRace()
        const tab = race.tab('A')
        tab.console = { ...console, error() {} }

        race.run(tab, enqueue + ';queue.configureMutationReplay(async()=>{record();throw Object.assign(new Error("Conflict"),{status:409})});' + start)
        race.onBeforeSet = name => {
            if (name.startsWith(completionPrefix)) throw new Error('Storage down')
        }
        race.run(tab, 'discardErr=null;try{queue.discardMutation(input.id)}catch(e){discardErr=e.message}')
        expect(tab.discardErr).toContain('Could not discard')
        expect(race.run(tab, 'queue.pendingMutations().length')).toBe(1)
        expect(race.values.has(completionPrefix + 'A:' + records[0].id)).toBe(false)
    })

    it('preserves permanent 4xx non-blocking classification across tabs and reloads, and rejects local pending waiters on discard', async () => {
        const { storageRace, records, enqueue, start } = await import('../../helpers/mutation-storage-race')
        const race = storageRace()
        const tab1 = race.tab('A')
        tab1.input = { ...records[0], leagueId: 'league-A', path: '/first-409' }
        race.run(tab1, enqueue + ';queue.configureMutationReplay(async()=>{record();throw Object.assign(new Error("Roster full"),{status:409})});' + start)

        const reloaded = race.tab('A')
        expect(race.run(reloaded, 'queue.pendingMutations()[0]')).toMatchObject({ status: 'failed', permanent: true, error: 'Roster full' })
        expect(race.run(reloaded, 'queue.hasBlockingMutations("A","league-A")')).toBe(false)
        reloaded.input = { ...records[1], accountId: 'A', leagueId: 'league-A', path: '/second-ok' }
        race.run(reloaded, enqueue + ';' + start)
        expect(reloaded.result).toBe('saved')
        expect(race.run(reloaded, 'queue.pendingMutations().map(j=>j.path)')).toEqual(['/first-409'])

        const offlineTab = race.tab('A')
        offlineTab.input = { ...records[1], accountId: 'A', id: '10000000-0000-4000-8000-000000000009', leagueId: 'league-B', path: '/pending-discard' }
        race.run(offlineTab, enqueue)
        race.run(offlineTab, 'queue.discardMutation(input.id)')
        expect(offlineTab.result).toBe('This action was discarded.')
        expect(race.run(offlineTab, 'queue.pendingMutations().map(j=>j.path)')).toEqual(['/first-409'])
    })
})
