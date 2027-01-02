import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { limitAnswer } from '@/lib/shared/answer'
import { errorCode, isRefusal, UNANSWERED } from '@/lib/shared/errors'
import { fenceDataRequests } from '@/lib/session-fetch'

const url = 'https://fixture.test/rest/v1/roster_players'
const codeOf = (request: Promise<unknown>) => request.then(() => 'answered', errorCode)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it.each<[string, () => Promise<Response>]>([
    ['nothing came back', () => new Promise(() => {})],
    ['the body never finished', async () => new Response(new ReadableStream({ start: body => body.enqueue(new TextEncoder().encode('[')) }))],
])('ends a request after 30 seconds when %s', async (_case, answer) => {
    const fetcher = vi.fn<typeof fetch>(answer)
    const request = limitAnswer(fetcher)(url)
    const code = codeOf(request)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(code).resolves.toBe(UNANSWERED)
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
})

it('keeps a caller\'s own abort apart from a lost connection', async () => {
    const aborts = limitAnswer((_input, init) => new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error))
    }))
    const caller = new AbortController()
    const request = aborts(url, { signal: caller.signal })
    caller.abort(new Error('Left the screen'))
    await expect(request).rejects.toThrow('Left the screen')
    await expect(codeOf(limitAnswer(async () => { throw new TypeError('Failed to fetch') })(url))).resolves.toBe(UNANSWERED)
})

// The one rule for every answer. PostgREST reports the app's own P0002 refusals as 500, and they too change nothing.
// 55P03 is no refusal: a second try can meet the lock of its own first try, which still goes on and is saved.
const ANSWERS: [status: number, body: string, code: string][] = [
    [504, '<html>Gateway Timeout</html>', UNANSWERED],
    [502, '{"message":"upstream"}', UNANSWERED],
    [503, '{"code":"PGRST001","message":"Database client error. Retrying the connection."}', UNANSWERED],
    [503, '{"code":"PGRST002","message":"Could not query the database"}', UNANSWERED],
    [503, '{"code":"WORKER_LIMIT","message":"Function failed due to not having enough compute resources"}', UNANSWERED],
    [500, '{"code":"57014","message":"canceling statement due to statement timeout"}', UNANSWERED],
    [500, '{"code":"XX000","message":"internal error"}', UNANSWERED],
    [429, '{"message":"Too many requests"}', UNANSWERED],
    [408, '{"code":"P0001","message":"Request timeout"}', UNANSWERED],
    [500, '{"code":"P0002","message":"They are no longer on your roster."}', 'P0002'],
    [500, '{"code":"55P03","message":"canceling statement due to lock timeout"}', UNANSWERED],
    [409, '{"code":"PT409","message":"This offer changed."}', 'PT409'],
    [400, '{"code":"P0001","message":"Roster is full"}', 'P0001'],
]
it.each(ANSWERS)('reads a %i reply of %s as %s', async (status, body, code) => {
    const reply = await fenceDataRequests(async () => new Response(body, { status }))(url)
    expect([reply.status, (await reply.json() as { code: string }).code]).toEqual([status, code])
    expect(isRefusal(status, body.startsWith('{') ? (JSON.parse(body) as { code?: string }).code : undefined)).toBe(code !== UNANSWERED)
})
