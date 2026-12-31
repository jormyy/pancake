import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Status = 'SUBSCRIBED' | 'TIMED_OUT' | 'CLOSED' | 'CHANNEL_ERROR'

const socket = vi.hoisted(() => {
    const joined = vi.fn()
    const channels: { topic: string; report: (status: Status) => void }[] = []
    return {
        channels, joined, getSession: vi.fn(),
        channel: (topic: string) => {
            const entry = { topic, report: (_status: Status) => {} }
            const channel = {
                on: () => channel,
                subscribe: (callback: (status: Status) => void) => {
                    joined(topic)
                    entry.report = callback
                    return channel
                },
            }
            channels.push(entry)
            return channel
        },
        removeChannel: async () => 'ok',
    }
})

vi.mock('@/lib/supabase', async () => {
    const { realtime, readStoredAuthState } = await import('../helpers/realtime-session')
    return { readStoredAuthState: vi.fn(readStoredAuthState), supabase: { realtime, auth: { getSession: socket.getSession }, channel: socket.channel, removeChannel: socket.removeChannel } }
})

import { readStoredAuthState } from '@/lib/supabase'
import { session, realtime } from '../helpers/realtime-session'
import { setSessionOwner } from '@/lib/session-cache-registry'

import { subscribeToTableChanges, unsubscribeFromTableChanges } from '@/lib/realtime'

const report = async (status: Status) => {
    socket.channels.at(-1)!.report(status)
    await vi.advanceTimersByTimeAsync(0)
}

const rooms = {
    'auction room': (draftId: string) => [
        { table: 'nominations', filter: `draft_id=eq.${draftId}` },
        { table: 'draft_budgets', filter: `draft_id=eq.${draftId}` },
        { table: 'drafts', event: 'UPDATE' as const, filter: `id=eq.${draftId}` },
    ],
    'rookie draft room': (draftId: string) => [
        { table: 'snake_draft_picks', filter: `draft_id=eq.${draftId}` },
        { table: 'drafts', event: 'UPDATE' as const, filter: `id=eq.${draftId}` },
    ],
    'unscoped feed': () => [{ table: 'nba_games' }],
}

beforeEach(() => {
    setSessionOwner(session.user.id)
    socket.joined.mockClear()
    vi.useFakeTimers()
    socket.channels.length = 0
})

afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
})

describe.each(Object.entries(rooms))('%s channel the server closed', (room, watches) => {
    it('subscribes again and catches up without the screen asking', async () => {
        const onStatus = vi.fn()
        const onReconnect = vi.fn(async () => true)
        const handle = subscribeToTableChanges(room, { mode: 'fallback', watches: watches(room), onChange: vi.fn(), onStatus, onReconnect })
        await report('SUBSCRIBED')
        // Room reads can predate the first private join; unrelated feeds still recover only after loss.
        expect(onReconnect).toHaveBeenCalledTimes(room === 'unscoped feed' ? 0 : 1)
        onReconnect.mockClear()
        await report('CLOSED')
        expect(onStatus).toHaveBeenLastCalledWith('CLOSED')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(socket.channels, 'A CLOSED channel never rejoins on its own. lib/realtime must open a new one; screens must not.').toHaveLength(2)
        await report('SUBSCRIBED')
        expect(onStatus).toHaveBeenLastCalledWith('SUBSCRIBED')
        expect(onReconnect).toHaveBeenCalledOnce()
        await unsubscribeFromTableChanges(handle)
    })

    it('stays closed once the screen unsubscribes', async () => {
        const handle = subscribeToTableChanges(room, { mode: 'fallback', watches: watches(`${room}-left`), onChange: vi.fn() })
        await report('SUBSCRIBED')
        await report('CLOSED')
        await unsubscribeFromTableChanges(handle)
        await vi.advanceTimersByTimeAsync(10_000)
        expect(socket.channels).toHaveLength(1)
    })
})

// A saved login opens the draft before the SDK's asynchronous initial auth event.
it.each(['restore', 'switch', 'leave'])('holds a cold private join through %s', async action => {
    realtime.accessTokenValue = null
    const { promise, resolve } = Promise.withResolvers<void>()
    const authenticate = realtime.setAuth.bind(realtime)
    vi.spyOn(realtime, 'setAuth').mockImplementationOnce(async token => { await promise; await authenticate(token) })
    const handle = subscribeToTableChanges('saved', {
        mode: 'fallback', watches: rooms['auction room']('saved'), onChange: vi.fn(),
    })
    try {
        expect(socket.joined).not.toHaveBeenCalled()
        if (action === 'switch') setSessionOwner('other-manager')
        if (action === 'leave') await unsubscribeFromTableChanges(handle)
        resolve()
        await vi.advanceTimersByTimeAsync(0)
        expect(socket.joined).toHaveBeenCalledTimes(action === 'restore' ? 1 : 0)
        if (action === 'restore') expect(realtime.accessTokenValue === session.access_token).toBe(true)
    } finally {
        resolve()
        await unsubscribeFromTableChanges(handle)
        await authenticate(session.access_token)
    }
})

// Until subscribe runs, the SDK cannot retry the join on its own.
it.each(['restore', 'switch', 'leave', 'unavailable'])('bounds pre-join recovery through %s', async action => {
    const read = vi.mocked(readStoredAuthState)
    const unavailable = { status: 'unavailable', session: null } as const
    if (action === 'unavailable') read.mockReturnValue(unavailable)
    else read.mockReturnValueOnce(unavailable)
    socket.getSession.mockReset().mockRejectedValue(new Error('Network unavailable'))
    const status = vi.fn()
    const handle = subscribeToTableChanges('saved', {
        mode: 'fallback', watches: rooms['auction room']('saved'), onChange: vi.fn(), onStatus: status,
    })
    try {
        await vi.advanceTimersByTimeAsync(0)
        expect(status).toHaveBeenCalledWith('CHANNEL_ERROR')
        read.mockClear()
        if (action === 'switch') setSessionOwner('other-manager')
        if (action === 'leave') await unsubscribeFromTableChanges(handle)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(socket.joined).toHaveBeenCalledTimes(action === 'restore' ? 1 : 0)
        if (action === 'switch' || action === 'leave') expect(read).not.toHaveBeenCalled()
        expect(socket.getSession).toHaveBeenCalledTimes(action === 'unavailable' ? 3 : 1)
    } finally {
        read.mockReset()
        await unsubscribeFromTableChanges(handle)
    }
})
