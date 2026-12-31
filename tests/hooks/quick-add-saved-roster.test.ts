// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FeedbackProvider } from '@/components/ui/feedback'
import { QuickAddModals } from '@/components/QuickAddModals'
import { useQuickAdd } from '@/hooks/use-quick-add'
import { saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import type { RosterView } from '@/lib/cache/view-types'
import type { RosterPlayer } from '@/lib/roster'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'
import { findAllByLabel, findByLabel, press } from '../helpers/dom-tree'
import { rosterPlayer } from '../helpers/fixtures'

vi.mock('@/hooks/use-roster-hold-check', () => ({ useRosterHoldCheck: () => ({ conflicts: [] }) }))
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('../helpers/mock-host'); return { Avatar: mockHost('Avatar') } })
vi.mock('@/components/ui/Sheet', async () => {
    const { mockHost } = await import('../helpers/mock-host')
    const Host = mockHost('Sheet')
    return { Sheet: ({ visible, ...props }: { visible: boolean }) => visible ? React.createElement(Host, props) : null }
})
// The real request queue, so a change starts the same unawaited version check as in the app.
vi.mock('@/lib/supabase', async () => {
    const { createClient } = await import('@supabase/supabase-js')
    const { createMutationFetch } = await import('@/lib/api-client')
    const { queuedRpcFetch } = await import('@/lib/cache/rpc-queue')
    const { sessionGeneration } = await import('@/lib/session-cache-registry')
    const origin = 'http://127.0.0.1:54321'
    const supabase = createClient(origin, 'key', {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: queuedRpcFetch(createMutationFetch((input, init) => fetch(input, init), sessionGeneration), origin, 'key') },
    })
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 'token', user: { id: 'account' } } }, error: null } as never)
    return { supabase, readStoredSessionTokens: () => null }
})

const LIMITS = { rosterSize: 2, irSlots: 1, taxiSlots: 0 }
const pickup = { id: 'pickup', display_name: 'Pickup' }
const claim = vi.fn()
let server: RosterPlayer[]
let writes: string[]
let rosterReads: number
let rosterReadFails: boolean
let holdRosterRead: Promise<void> | undefined
let writeReply: 'ok' | 'lost' | 'refused'
let releaseVersion: () => void
let versionReply: Promise<void>
let screen: RenderResult
let quickAdd: ReturnType<typeof useQuickAdd>

const member = (name: string, injury: string | null = null) => {
    const row = rosterPlayer({ id: `row-${name}` })
    return { ...row, players: { ...row.players, id: `player-${name}`, display_name: `Player ${name}`, injury_status: injury } }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function write(name: string, apply: () => void) {
    if (writes.at(-1) !== name) writes.push(name)
    if (writeReply === 'refused') return json({ code: 'P0001', message: 'Player A is locked.', error: 'Player A is locked.' }, 400)
    apply()
    if (writeReply === 'lost') throw new TypeError('Failed to fetch')
    return json(null)
}

async function network(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input))
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    if (pathname.endsWith('/rpc/drop_player_atomic')) {
        const id = body.p_roster_player_id
        return write(`drop ${id}`, () => { server = server.filter(row => row.id !== id) })
    }
    if (pathname.endsWith('/league/roster/ir')) {
        return write(`ir ${body.rosterPlayerId}`, () => { server = server.map(row => row.id === body.rosterPlayerId ? { ...row, is_on_ir: body.isOnIR } : row) })
    }
    if (pathname.endsWith('/rpc/add_free_agent_atomic')) return write(`add to ${body.p_to_ir ? 'IR' : 'active'}`, () => {})
    if (pathname.endsWith('/version')) {
        await versionReply
        return json({ version: '11', changes: [{ version: '11', topic: 'roster', scope: {}, created_at: '2026-12-31T00:00:00Z' }] })
    }
    if (pathname.endsWith('/league_seasons')) return json({ id: 'season' })
    if (pathname.endsWith('/roster_players')) {
        rosterReads += 1
        await holdRosterRead
        return rosterReadFails ? json({ message: 'Roster unavailable' }, 400) : json(server.map(row => ({ ...row, member_id: 'member' })))
    }
    return json([])
}

function Probe({ memberId = 'member', leagueId = 'league' }: { memberId?: string; leagueId?: string }) {
    quickAdd = useQuickAdd({ memberId, leagueId, limits: LIMITS, onChanged: () => {}, onClaimInstead: claim })
    return React.createElement(QuickAddModals, { quickAdd, memberId, limits: LIMITS })
}
const app = (props: React.ComponentProps<typeof Probe> = {}) => React.createElement(FeedbackProvider, null, React.createElement(Probe, props))
const text = () => document.body.textContent ?? ''
const offered = (action: string) => findAllByLabel(document.body, action).length

async function mount(...roster: RosterPlayer[]) {
    server = roster
    saveScreenView(screenScope('roster', 'league', 'member', {}, 'account'), { roster, taxiExitPlayerIds: [] } as unknown as RosterView, '10', true)
    await act(async () => { screen = render(app()) })
}
async function open(...roster: RosterPlayer[]) {
    await mount(...roster)
    await act(async () => { await quickAdd.handleAdd(pickup) })
    expect(text()).toContain('over the limit.')
}
async function tap(label: string) {
    await act(async () => { await press(findByLabel(document.body, label)) })
}
async function drop(name: string) {
    await tap(`Drop Player ${name}`)
    expect(text()).toContain('You can’t undo the drop.')
    await tap('Drop')
}
const settled = () => vi.waitFor(() => { if (document.querySelector('button[disabled]')) throw new Error('A change is still running.') })

beforeEach(() => {
    localStorage.clear()
    setSessionOwner('account')
    clearSessionCaches(true)
    claim.mockReset()
    writes = []
    rosterReads = 0
    rosterReadFails = false
    holdRosterRead = undefined
    writeReply = 'ok'
    versionReply = new Promise(resolve => { releaseVersion = resolve })
    vi.stubGlobal('fetch', network)
})
afterEach(async () => {
    await act(async () => { releaseVersion(); await versionReply })
    cleanup()
    vi.unstubAllGlobals()
})

it.each(['after', 'before'] as const)('opens the claim after one drop when the version check answers %s the roster read', async order => {
    await open(member('A'), member('B'), member('C'))
    if (order === 'before') releaseVersion()
    await drop('A')
    await vi.waitFor(() => expect(claim).toHaveBeenCalledExactlyOnceWith(pickup))
    expect(text()).not.toContain('over the limit.')
    expect(writes).toEqual(['drop row-A'])
    expect(server).toHaveLength(2)
})

it('opens the claim after one move to IR without asking for a drop', async () => {
    await open(member('A', 'Out'), member('B'), member('C'))
    await tap('Move Player A to IR')
    await vi.waitFor(() => expect(claim).toHaveBeenCalledExactlyOnceWith(pickup))
    expect(offered('Drop Player B')).toBe(0)
    expect(writes).toEqual(['ir row-A'])
})

it('adds an injured pickup to the active spot after the last IR slot is filled', async () => {
    const injured = member('A', 'Out')
    await mount(injured, member('B'))
    await act(async () => { quickAdd.setDropPickerPlayer({ ...pickup, injury_status: 'Out' }) })
    await act(async () => { await quickAdd.handleMoveToIRAndAdd(injured) })
    expect(writes).toEqual(['ir row-A', 'add to active'])
    expect(quickAdd.dropPickerPlayer).toBeNull()
})

it('still asks for each drop the server needs', async () => {
    await open(member('A'), member('B'), member('C'), member('D'))
    await drop('A')
    await vi.waitFor(() => expect(text()).toContain('Active roster is 1 over the limit.'))
    expect(offered('Drop Player A')).toBe(0)
    expect(claim).not.toHaveBeenCalled()
    await act(settled)
    await drop('B')
    await vi.waitFor(() => expect(claim).toHaveBeenCalledExactlyOnceWith(pickup))
    expect(writes).toEqual(['drop row-A', 'drop row-B'])
})

it('offers no other drop when the roster cannot be read again, then claims from the next attempt', async () => {
    await open(member('A'), member('B'), member('C'))
    rosterReadFails = true
    await drop('A')
    await vi.waitFor(() => expect(text()).toContain('Your latest roster did not load.'))
    expect(offered('Drop Player B')).toBe(0)
    expect(claim).not.toHaveBeenCalled()

    // The version check has still not answered, so the saved view lists Player A.
    await act(async () => { await quickAdd.handleAdd(pickup) })
    expect(offered('Drop Player B')).toBe(0)
    expect(claim).not.toHaveBeenCalled()
    rosterReadFails = false
    await act(async () => { await quickAdd.handleAdd(pickup) })
    expect(claim).toHaveBeenCalledExactlyOnceWith(pickup)
    expect(writes).toEqual(['drop row-A'])
})

it('opens the claim when a drop succeeded but its reply was lost', async () => {
    await open(member('A'), member('B'), member('C'))
    writeReply = 'lost'
    await drop('A')
    await vi.waitFor(() => expect(claim).toHaveBeenCalledExactlyOnceWith(pickup))
    expect(offered('Drop Player B')).toBe(0)
    expect(server).toHaveLength(2)
})

it('keeps the choices and says why when the server refuses a drop', async () => {
    await open(member('A'), member('B'), member('C'))
    writeReply = 'refused'
    await drop('A')
    await vi.waitFor(() => expect(text()).toContain('Player A is locked.'))
    expect(offered('Drop Player A')).toBe(1)
    expect(offered('Drop Player B')).toBe(1)
    expect(claim).not.toHaveBeenCalled()
    expect(server).toHaveLength(3)
})

it.each([['team', { memberId: 'other' }], ['league', { leagueId: 'other' }]] as const)('does not continue for a different %s chosen while the roster is read again', async (_kind, owner) => {
    await open(member('A'), member('B'), member('C'))
    let release!: () => void
    holdRosterRead = new Promise(resolve => { release = resolve })
    const before = rosterReads
    await drop('A')
    await vi.waitFor(() => expect(rosterReads).toBeGreaterThan(before))
    await act(async () => { screen.rerender(app(owner)) })
    await act(async () => { release(); await holdRosterRead; await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(claim).not.toHaveBeenCalled()
    expect(offered('Drop Player B')).toBe(0)
    expect(writes).toEqual(['drop row-A'])
})

it('changes nothing when the drop is cancelled', async () => {
    await open(member('A'), member('B'), member('C'))
    await tap('Drop Player A')
    await tap('Cancel')
    expect(writes).toEqual([])
    expect(claim).not.toHaveBeenCalled()
    expect(offered('Drop Player A')).toBe(1)
})
