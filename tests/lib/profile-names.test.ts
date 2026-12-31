// Intent: a Profile save stores both names or clearly keeps what was not saved while other updates
// run, repeats apply once, and saving still works when the app is released before its database function.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveProfileNames } from '@/lib/auth'
import { listenForProfileUpdates } from '@/lib/profile-updates'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'

const send = vi.hoisted(() => vi.fn<typeof fetch>())
vi.mock('@/lib/web-push', () => ({}))
vi.mock('@/lib/supabase', async () => {
    const { createClient } = await import('@supabase/supabase-js')
    const { createMutationFetch } = await import('@/lib/api-client')
    return { supabase: createClient('http://127.0.0.1:59201', 'public-key', { db: { retry: false }, global: { fetch: createMutationFetch(send) } }) }
})

const team = { memberId: 'member', name: 'Oak Grove' }
const stored = () => new Response(null, { status: 204 })
const lockTimeout = () => Response.json({ code: '55P03', message: 'canceling statement due to lock timeout' }, { status: 500 })
const missingFunction = (code = 'PGRST202') => Response.json({ code, message: 'Could not find the function' }, { status: 404 })
const requests = () => send.mock.calls.map(([url, init]) => ({
    path: new URL(String(url)).pathname.replace('/rest/v1/', ''), body: JSON.parse(String(init?.body)),
    id: new Headers(init?.headers).get('x-request-id'),
}))
const shown = vi.fn()
let stopListening: () => void

beforeEach(() => {
    clearSessionCaches()
    setSessionOwner('manager')
    stopListening = listenForProfileUpdates('manager', shown)
})
afterEach(() => {
    stopListening()
    setSessionOwner(null)
    vi.resetAllMocks()
    vi.unstubAllGlobals()
})

it('repeats a save refused by another update once, as the same request for both names', async () => {
    send.mockResolvedValueOnce(lockTimeout()).mockResolvedValueOnce(stored())
    await saveProfileNames('manager', 'June Maple', team)
    const [first, second] = requests()
    expect(first).toMatchObject({ path: 'rpc/save_profile_names_atomic',
        body: { p_display_name: 'June Maple', p_member_id: 'member', p_team_name: 'Oak Grove' } })
    expect(second).toEqual(first)
    expect(send).toHaveBeenCalledTimes(2)
    expect(shown).toHaveBeenCalledExactlyOnceWith({ display_name: 'June Maple' })
})

it('rejects without showing the new name when both attempts are refused', async () => {
    send.mockImplementation(async () => lockTimeout())
    await expect(saveProfileNames('manager', 'June Maple', team)).rejects.toMatchObject({ code: '55P03' })
    expect(send).toHaveBeenCalledTimes(2)
    expect(shown).not.toHaveBeenCalled()
})

it('refuses an offline save instead of leaving it waiting out of sight', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    await expect(saveProfileNames('manager', 'June Maple', team)).rejects.toThrow('Connect to the internet to make this change.')
    expect(send).not.toHaveBeenCalled()
})

it.each([
    ['never had', 'PGRST202'],
    ['just lost', '42883'],
])('saves both names one at a time when the database %s the function', async (_state, code) => {
    let finishDisplayName!: (response: Response) => void
    send.mockResolvedValueOnce(missingFunction(code))
        .mockReturnValueOnce(new Promise(resolve => { finishDisplayName = resolve }))
        .mockResolvedValueOnce(stored())
    const saving = saveProfileNames('manager', 'June Maple', team)
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    await new Promise(resolve => setTimeout(resolve))
    expect(requests()[1]).toMatchObject({ path: 'profiles', body: { display_name: 'June Maple' } })
    expect(send).toHaveBeenCalledTimes(2)
    finishDisplayName(stored())
    await saving
    expect(requests()[2]).toMatchObject({ path: 'rpc/save_client_settings_atomic',
        body: { p_kind: 'team', p_settings: { memberId: 'member', teamName: 'Oak Grove' } } })
    expect(shown).toHaveBeenCalledExactlyOnceWith({ display_name: 'June Maple' })
})

it('leaves the team name alone when the older display name write fails', async () => {
    send.mockResolvedValueOnce(missingFunction()).mockResolvedValueOnce(lockTimeout())
    await expect(saveProfileNames('manager', 'June Maple', team)).rejects.toMatchObject({ code: '55P03' })
    expect(requests().map(request => request.path)).toEqual(['rpc/save_profile_names_atomic', 'profiles'])
    expect(shown).not.toHaveBeenCalled()
})

it('says which name was not saved when only the older display name write succeeds', async () => {
    send.mockResolvedValueOnce(missingFunction()).mockResolvedValueOnce(stored()).mockImplementation(async () => lockTimeout())
    await expect(saveProfileNames('manager', 'June Maple', team))
        .rejects.toThrow('Your display name was saved. Your team name was not. Try again.')
    expect(shown).toHaveBeenCalledExactlyOnceWith({ display_name: 'June Maple' })
})
