// @vitest-environment happy-dom
// The version check decides whether a saved page counts as current, so it must sign its request as the person whose page it is.
// These tests run the real sign-in client on real storage. Only the network and the browser's lock are stand-ins.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { authSession, fixtureProject } from '../helpers/auth-session'

const key = 'sb-auth-fixture-auth-token'
const soon = (seconds: number) => Math.floor(Date.now() / 1000) + seconds
const save = (session: unknown) => localStorage.setItem(key, JSON.stringify(session))
const scope = { accountId: 'owner', leagueId: 'league', memberId: 'member', screen: 'players' as const }
const change = { version: '7', topic: 'roster', scope: {}, created_at: '2026-11-02T00:00:00Z' }
const reply = () => Response.json({ version: '7', changes: [change] })
const renewed = authSession('owner', soon(7200))

let answer: () => Response | Promise<Response>
let asked: string[]
let renewals: number
let locks: Promise<void>
let close: (() => Promise<unknown>)[]

/** One open tab: its own copy of every module, on the storage all tabs share. */
async function tab() {
    vi.resetModules()
    const cache = await import('@/lib/cache/screen-cache')
    const versions = await import('@/lib/league-version')
    const sessions = await import('@/lib/session-cache-registry')
    const { auth } = (await import('@/lib/supabase')).supabase
    // Its renewal timer would otherwise fire after the test and fail the whole run.
    close.push(async () => { await auth.initialize(); await auth.dispose() })
    sessions.setSessionOwner('owner')
    // A page saved at 6, with nothing yet to say whether 6 is still the latest.
    cache.saveScreenView(scope, { players: [] }, '6')
    versions.seedLeagueVersion('league', '6')
    return { cache, versions, sessions, check: () => cache.revalidateScreenVersion(scope) }
}
const unconfirmed = ({ versions }: Awaited<ReturnType<typeof tab>>) => expect(versions.leagueVersionSnapshot('league')).toEqual({ version: '6', changes: [], needsVerification: true })

beforeEach(() => {
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', fixtureProject)
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'synthetic-test-key')
    answer = reply
    asked = []
    renewals = 0
    locks = Promise.resolve()
    close = []
    vi.spyOn(navigator, 'locks', 'get').mockReturnValue({
        request: async (_name: string, _options: unknown, run: (lock: object) => unknown) => { await locks; return run({}) },
    } as never)
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input)
        if (url.includes('/version?')) {
            asked.push(new Headers(init?.headers).get('Authorization')!.replace('Bearer ', ''))
            return answer()
        }
        renewals += 1
        return Response.json({ ...renewed, expires_in: 7200 })
    }))
})
afterEach(async () => {
    await Promise.all(close.map(end => end()))
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    localStorage.clear()
    sessionStorage.clear()
})

it('asks at once with the saved sign-in while the browser holds the sign-in lock back', async () => {
    const session = authSession('owner')
    save(session)
    locks = new Promise(resolve => { close.push(async () => resolve()) })
    const page = await tab()
    expect((await page.check()).version).toBe('7')
    expect(asked).toEqual([session.access_token])
    expect(renewals).toBe(0)
})

it.each([['has expired', -60], ['is about to be renewed', 80]])('waits for the renewed sign-in when the saved one %s', async (_, seconds) => {
    save(authSession('owner', soon(seconds)))
    const page = await tab()
    expect((await page.check()).version).toBe('7')
    expect(asked).toEqual([renewed.access_token])
    expect(renewals).toBe(1)
})

it.each([
    ['the sign-in is gone', () => localStorage.removeItem(key)],
    ['another tab signed out, with the sign-in still saved', () => localStorage.setItem(`${key}-local-logout`, JSON.stringify({ id: 'out', signedOut: true, generation: 1 }))],
    ['another account has signed in', () => save(authSession('other'))],
])('asks nothing and confirms nothing when %s', async (_, happen) => {
    save(authSession('owner'))
    const page = await tab()
    happen()
    await expect(page.check()).rejects.toThrow('Your account changed. Please retry.')
    expect(asked).toEqual([])
    unconfirmed(page)
})

it.each([['the same person signs out and in again', 'owner'], ['someone else signs in', 'other']])('drops a reply that was on its way when %s', async (_, next) => {
    save(authSession('owner'))
    let release!: (response: Response) => void
    answer = () => new Promise(resolve => { release = resolve })
    const page = await tab()
    const check = page.check()
    await vi.waitFor(() => expect(asked).toHaveLength(1))
    page.sessions.setSessionOwner(null)
    save(authSession(next))
    page.sessions.setSessionOwner(next)
    release(reply())
    await expect(check).rejects.toThrow('Your account changed. Please retry.')
    expect(page.versions.leagueVersionSnapshot('league')).toEqual({ version: '0', changes: [] })
})

it('keeps a reply that was on its way when the sign-in was renewed, and asks with the new one next', async () => {
    const first = authSession('owner')
    save(first)
    const page = await tab()
    answer = () => { save(renewed); return reply() }
    expect((await page.check()).version).toBe('7')
    await page.check()
    expect(asked).toEqual([first.access_token, renewed.access_token])
    expect(renewals).toBe(0)
})

it('signs each open tab\'s check with the sign-in the tabs share', async () => {
    save(authSession('owner'))
    const one = await tab()
    const two = await tab()
    save(renewed)
    await one.check()
    await two.check()
    expect(asked).toEqual([renewed.access_token, renewed.access_token])
    expect(renewals).toBe(0)
})
