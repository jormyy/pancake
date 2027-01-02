// @vitest-environment happy-dom
import { RealtimeClient } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import { subscribeToTableChanges, unsubscribeFromTableChanges } from '@/lib/realtime'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { session } from '../helpers/realtime-session'

const server = vi.hoisted(() => ({ client: null as unknown, sockets: [] as { readyState: number }[], joins: [] as string[] }))
vi.mock('@/lib/supabase', async () => {
    const { readStoredAuthState } = await import('../helpers/realtime-session')
    const client = () => server.client as RealtimeClient
    return { readStoredAuthState, supabase: {
        get realtime() { return client() },
        channel: (...args: Parameters<RealtimeClient['channel']>) => client().channel(...args),
        removeChannel: (...args: Parameters<RealtimeClient['removeChannel']>) => client().removeChannel(...args),
    } }
})

// A server that accepts every join and leave.
class Socket {
    readyState = 0
    bufferedAmount = 0
    onopen?: () => void
    onclose?: (event: { code: number }) => void
    onmessage?: (event: { data: string }) => void
    onerror?: () => void
    constructor() {
        server.sockets.push(this)
        setTimeout(() => { this.readyState = 1; this.onopen?.() })
    }
    send(data: string) {
        const [joinRef, ref, topic, event] = JSON.parse(data) as string[]
        if (event === 'phx_join') server.joins.push(topic!)
        setTimeout(() => this.onmessage?.({ data: JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: {} }]) }))
    }
    // Slower to close than the client waits for, as on a weak phone signal.
    close() {
        this.readyState = 2
        setTimeout(() => { this.readyState = 3; this.onclose?.({ code: 1000 }) }, 2_500)
    }
}

let visibility: DocumentVisibilityState = 'visible'
const show = (next: DocumentVisibilityState) => {
    visibility = next
    document.dispatchEvent(new Event('visibilitychange'))
}
afterEach(() => { vi.restoreAllMocks() })

it('closes the socket while the page is hidden, then rejoins and catches up on return', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
    const client = new RealtimeClient('http://localhost/realtime/v1', { params: { apikey: 'local' }, transport: Socket as never })
    server.client = client
    setSessionOwner(session.user.id)
    await client.setAuth(session.access_token)
    const onReconnect = vi.fn()
    const handle = subscribeToTableChanges('trades', { mode: 'fallback', watches: [{ table: 'trades', filter: 'league_id=eq.one' }],
        onChange: vi.fn(), onReconnect })
    await vi.waitFor(() => expect(server.joins).toHaveLength(1))
    await vi.waitFor(() => expect(client.getChannels()[0]!.state).toBe('joined'))

    show('hidden')
    await vi.waitFor(() => expect(server.sockets[0]!.readyState).toBeGreaterThanOrEqual(2))
    subscribeToTableChanges('claims', { mode: 'fallback', watches: [{ table: 'waiver_claims', filter: 'member_id=eq.one' }], onChange: vi.fn() })
    await new Promise(resolve => setTimeout(resolve, 1_200))
    expect(server.sockets).toHaveLength(1)
    expect(onReconnect).not.toHaveBeenCalled()

    show('visible')
    await vi.waitFor(() => expect(onReconnect).toHaveBeenCalledOnce(), { timeout: 6_000 })
    expect(server.joins.sort()).toEqual(['realtime:l1:league:one', 'realtime:l1:league:one', 'realtime:l1:member:one'])
    expect(server.sockets).toHaveLength(2)
    await unsubscribeFromTableChanges(handle)
    await client.removeAllChannels()
}, 15_000)
