// @vitest-environment happy-dom
// Intent: a save belongs to the account that pressed Save. The SDK reads the signed-in session only after the save starts,
// so another tab can finish signing in as someone else first. Neither stored profile may then take the wrong name.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { authSession, fixtureProject } from '../helpers/auth-session'
import type { queueMutation } from '@/lib/cache/mutation-queue'

type Lookup = { run: () => Promise<unknown>; done: (value: Promise<unknown>) => void }
const stored: Record<string, string> = {}
let leagues: string[]
let sent: Headers[]
let holding = false
let lookups: Lookup[]
let client: typeof import('@/lib/supabase').supabase
let auth: typeof import('@/lib/auth')
let league: typeof import('@/lib/league')
let queue: { queueMutation: typeof queueMutation; pendingMutations: () => { accountId: string; body: string }[] }
let setOwner: (owner: string) => void

const signer = (headers: Headers) => JSON.parse(atob(headers.get('Authorization')!.split('.')[1])).sub as string
const signIn = (user: string) => {
    localStorage.setItem('sb-auth-fixture-auth-token', JSON.stringify({ ...authSession(user), expires_in: 3600 }))
}

beforeEach(async () => {
    Object.assign(stored, { Ava: 'Ava', Ben: 'Ben' })
    leagues = []
    sent = []
    lookups = []
    holding = false
    vi.resetModules()
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', fixtureProject)
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_fixture')
    vi.stubGlobal('BroadcastChannel', undefined)
    // The SDK takes this lock for each session read. Holding it is another tab's sign-in or refresh in progress.
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
        request: (_name: string, _options: LockOptions, grant: (lock: object) => Promise<unknown>) => holding
            ? new Promise(done => { lookups.push({ run: () => grant({}), done }) }) : grant({}),
    } })
    // The database functions act for whoever signed the request, as auth.uid() does.
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
        const headers = new Headers(init?.headers)
        const name = new URL(String(input)).pathname.split('/').at(-1)
        if (name === 'save_profile_names_atomic') {
            sent.push(headers)
            stored[signer(headers)] = JSON.parse(String(init?.body)).p_display_name
            return new Response(null, { status: 204 })
        }
        if (name === 'create_league') {
            sent.push(headers)
            leagues.push(signer(headers))
            return Response.json({ id: 'league', name: 'Maple' })
        }
        return Response.json([])
    }))
    signIn('Ava')
    client = (await import('@/lib/supabase')).supabase
    auth = await import('@/lib/auth')
    league = await import('@/lib/league')
    queue = await import('@/lib/cache/mutation-queue')
    setOwner = (await import('@/lib/session-cache-registry')).setSessionOwner
    setOwner('Ava')
    // Only the save under test may be waiting for the session.
    await client.auth.stopAutoRefresh()
    await client.auth.getSession()
})
afterEach(() => {
    localStorage.clear()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    Reflect.deleteProperty(navigator, 'locks')
})

async function heldSave(save: () => Promise<unknown>) {
    holding = true
    const result = save().then(() => 'saved', (error: Error) => error.message)
    await vi.waitFor(() => expect(lookups).not.toHaveLength(0))
    return async (afterRead = () => {}) => {
        const reads = await Promise.all(lookups.map(lookup => lookup.run()))
        afterRead()
        holding = false
        lookups.forEach((lookup, index) => lookup.done(Promise.resolve(reads[index])))
        return result
    }
}

it('saves an ordinary name to its own account and keeps the account marker out of the request', async () => {
    const release = await heldSave(() => auth.saveProfileNames('Ava', 'Ava Maple'))
    expect(await release()).toBe('saved')
    expect(stored).toEqual({ Ava: 'Ava Maple', Ben: 'Ben' })
    expect([...sent[0].keys()].map(name => name.toLowerCase())).not.toContain('x-pancake-account')
})

it.each(['before', 'after'])('refuses a held name save when Ben signs in, %s this tab hears of it', async heard => {
    const release = await heldSave(() => auth.saveProfileNames('Ava', 'Ava Maple'))
    signIn('Ben')
    if (heard === 'after') setOwner('Ben')
    expect(await release()).toContain('Your account changed. Please retry.')
    expect(stored).toEqual({ Ava: 'Ava', Ben: 'Ben' })
    expect(sent).toEqual([])
})

it('never files a name under Ben when he signs in between the session read and the save', async () => {
    const release = await heldSave(() => auth.saveProfileNames('Ava', 'Ava Maple'))
    const outcome = release(() => {
        signIn('Ben')
        setOwner('Ben')
        // Ben's own unsent action makes a later save wait in his queue.
        void queue.queueMutation({ accountId: 'Ben', leagueId: null, rowIds: [], path: '/ben', body: '{}' }).catch(() => {})
    })
    expect(await outcome).toContain('Your account changed. Please retry.')
    expect(queue.pendingMutations().map(job => job.body)).toEqual(['{}'])
    expect(stored).toEqual({ Ava: 'Ava', Ben: 'Ben' })
})

it('refuses to start a save for an account that has already left', async () => {
    setOwner('Ben')
    signIn('Ben')
    await expect(auth.saveProfileNames('Ava', 'Ava Maple')).rejects.toThrow('Your account changed. Please retry.')
    await expect(league.createLeague('Ava', 'Maple', 'Comets')).rejects.toThrow('Your account changed. Please retry.')
    expect(stored).toEqual({ Ava: 'Ava', Ben: 'Ben' })
    expect(sent).toEqual([])
})

it('does not create Ava’s league for Ben', async () => {
    const release = await heldSave(() => league.createLeague('Ava', 'Maple', 'Comets'))
    signIn('Ben')
    expect(await release()).toContain('Your account changed. Please retry.')
    expect(leagues).toEqual([])
})
