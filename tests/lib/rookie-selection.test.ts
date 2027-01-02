import { afterEach, expect, it, vi } from 'vitest'
import { makeRookieSelection } from '@/lib/rookieDraft'
import { setSessionOwner } from '@/lib/session-cache-registry'

const session = vi.hoisted(() => ({ account: 'suns' }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: session.account } } } }) } } }))
vi.mock('@/lib/realtime', () => ({}))
vi.mock('@/lib/cache/screen-cache', () => ({ refreshScreenVersions: vi.fn() }))

const choice = { memberId: 'suns', playerId: 'milo', destination: 'active' as const, dropRosterPlayerIds: [],
    expectedOverallPick: 2, requestId: 'be6478c1-c4a9-43b3-9234-7b57ef79d418' }

afterEach(() => { vi.unstubAllGlobals(); setSessionOwner(null) })

// A manual pick belongs to this turn. Only the manager can retry after checking the board.
it('does not resend a rookie selection after a lost reply and preserves the confirmation ID', async () => {
    setSessionOwner('suns')
    const send = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Connection lost'))
    vi.stubGlobal('fetch', send)
    await expect(makeRookieSelection('rookies', choice)).rejects.toMatchObject({ code: 'unanswered' })
    expect(send).toHaveBeenCalledOnce()
    const [, request] = send.mock.calls[0]
    expect(new Headers(request?.headers).get('x-request-id')).toBe(choice.requestId)
    expect(JSON.parse(String(request?.body))).toEqual(choice)
})

it('rejects an offline confirmation instead of queuing it for a different turn', async () => {
    setSessionOwner('suns')
    vi.stubGlobal('navigator', { onLine: false })
    const send = vi.fn()
    vi.stubGlobal('fetch', send)
    await expect(makeRookieSelection('rookies', choice)).rejects.toThrow('Connect to the internet')
    expect(send).not.toHaveBeenCalled()
})
