// @vitest-environment happy-dom
// Intent: a save belongs to the account that pressed Save. The SDK reads the signed-in session only after the save starts,
// so another tab can finish signing in as someone else first. Neither stored profile may then take the wrong name, and
// neither account the wrong password.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { authSession, fixtureProject } from '../helpers/auth-session'
import type { queueMutation } from '@/lib/cache/mutation-queue'

type Lookup = { run: () => Promise<unknown>; done: (value: Promise<unknown>) => void }
const stored: Record<string, string> = {}
const passwords: Record<string, string> = {}
let renewalFails = false
let onAccountRead: (() => void) | undefined
let leagues: string[]
let sent: Headers[]
let holding = false
let lookups: Lookup[]
let client: typeof import('@/lib/supabase').supabase
let auth: typeof import('@/lib/auth')
let league: typeof import('@/lib/league')
let queue: { queueMutation: typeof queueMutation; pendingMutations: () => { accountId: string; body: string }[] }
let setOwner: (owner: string) => void
let holdReplay: (held: boolean) => void

const signer = (headers: Headers) => JSON.parse(atob(headers.get('Authorization')!.split('.')[1])).sub as string
const savedKey = 'sb-auth-fixture-auth-token'
const signIn = (user: string, expiresAt?: number) => {
    localStorage.setItem(savedKey, JSON.stringify({ ...authSession(user, expiresAt), expires_in: 3600 }))
}
const account = (name: string) => ({ id: name, aud: 'authenticated', email: `${name}@example.test` })

beforeEach(async () => {
    Object.assign(stored, { Ava: 'Ava', Ben: 'Ben' })
    Object.assign(passwords, { Ava: 'maple-old', Ben: 'oak-ben' })
    renewalFails = false
    onAccountRead = undefined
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
        const url = new URL(String(input))
        const name = url.pathname.split('/').at(-1)
        // The sign-in service also acts for whoever signed the request.
        if (url.pathname === '/auth/v1/user') {
            if (init?.method === 'PUT') passwords[signer(headers)] = JSON.parse(String(init.body)).password
            else onAccountRead?.()
            return Response.json(account(signer(headers)))
        }
        if (url.pathname === '/auth/v1/token') {
            if (renewalFails) throw new TypeError('Failed to fetch')
            const login = JSON.parse(String(init?.body)) as { email: string; password: string }
            const user = login.email.split('@')[0]
            return login.password === passwords[user]
                ? Response.json({ ...authSession(user), expires_in: 3600, user: account(user) })
                : Response.json({ error_code: 'invalid_credentials', msg: 'Invalid login credentials' }, { status: 400 })
        }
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
    const mutations = await import('@/lib/cache/mutation-queue')
    queue = mutations
    holdReplay = mutations.holdMutationReplay
    setOwner = (await import('@/lib/session-cache-registry')).setSessionOwner
    setOwner('Ava')
    // Only the save under test may be waiting for the session.
    await client.auth.stopAutoRefresh()
    await client.auth.getSession()
})
afterEach(() => {
    vi.useRealTimers()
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
    expect(await release()).toBe('Your account changed. Please retry.')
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
    expect(await outcome).toBe('Your account changed. Please retry.')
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
    expect(await release()).toBe('Your account changed. Please retry.')
    expect(leagues).toEqual([])
})

const UNCHECKED = 'We could not check your current password. Check your connection and try again.'
const changePassword = () => auth.changePassword('maple-old', 'maple-new').then(() => 'changed', (error: Error) => error.message)

it('changes the password of the account that asked and keeps it signed in', async () => {
    expect(await changePassword()).toBe('changed')
    expect(passwords).toEqual({ Ava: 'maple-new', Ben: 'oak-ben' })
    expect(JSON.parse(localStorage.getItem(savedKey)!).user.id).toBe('Ava')
})

it.each(['before the old password is checked', 'once the old password is checked', 'just before the new password is sent'])(
    'changes neither password when Ben signs in %s', async moment => {
        let reads = 0
        onAccountRead = () => {
            reads += 1
            if (moment === (reads === 1 ? 'before the old password is checked' : 'just before the new password is sent')) signIn('Ben')
        }
        client.auth.onAuthStateChange(event => {
            if (event === 'SIGNED_IN' && moment === 'once the old password is checked') signIn('Ben')
        })
        expect(await changePassword()).toBe('Your account changed. Please retry.')
        expect(passwords).toEqual({ Ava: 'maple-old', Ben: 'oak-ben' })
        expect(JSON.parse(localStorage.getItem(savedKey)!).user.id).toBe('Ben')
    },
)

// Only the sign-in service's own refusal says that the password is wrong.
it.each<[string, string, (path: string) => Response | Promise<never> | undefined]>([
    ['the password check is never answered', UNCHECKED, path => path.endsWith('/token') ? new Promise(() => {}) : undefined],
    ['the password check fails on the server', UNCHECKED, path => path.endsWith('/token') ? Response.json({ msg: 'Too many requests' }, { status: 429 }) : undefined],
    ['the account read is never answered', UNCHECKED, path => path.endsWith('/user') ? new Promise(() => {}) : undefined],
    ['the password is wrong', 'Your current password is incorrect.', path => path.endsWith('/token') ? Response.json({ error_code: 'invalid_credentials', msg: 'Invalid login credentials' }, { status: 400 }) : undefined],
])('changes no password and says why when %s', async (_case, words, answer) => {
    vi.useFakeTimers()
    const server = fetch
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => await answer(new URL(String(input)).pathname) ?? server(input, init)))
    let outcome = 'waiting'
    void changePassword().then(result => { outcome = result })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(outcome).toBe(words)
    expect(passwords).toEqual({ Ava: 'maple-old', Ben: 'oak-ben' })
})

it('keeps a save made while an expired sign-in cannot renew, then sends it once it can', async () => {
    vi.useFakeTimers()
    signIn('Ava', Math.floor(Date.now() / 1000) - 5)
    renewalFails = true
    holdReplay(true)
    let outcome = 'waiting'
    const save = auth.saveProfileNames('Ava', 'Ava Maple').then(() => { outcome = 'saved' }, (error: Error) => { outcome = error.message })
    // The SDK retries a failed renewal for up to 30 seconds before it sends the save unsigned.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(outcome).toBe('waiting')
    expect(queue.pendingMutations()).toHaveLength(1)
    expect(sent).toEqual([])

    signIn('Ava')
    holdReplay(false)
    await vi.advanceTimersByTimeAsync(1_000)
    await save
    expect(outcome).toBe('saved')
    expect(stored).toEqual({ Ava: 'Ava Maple', Ben: 'Ben' })
})
