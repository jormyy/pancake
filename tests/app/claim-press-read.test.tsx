// @vitest-environment happy-dom
// Pressing Claim reads the roster before the form opens. The form fills in from that read, but facts can change before or
// after it opens, so only the form's own server read may turn its controls and Submit on. A later change that undoes a
// choice has to say so, and Submit waits for the person's answer.
import { createElement, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QuickAddModals } from '@/components/QuickAddModals'
import ClaimPlayerScreen from '@/components/screens/modals/claim-player'
import { FeedbackProvider } from '@/components/ui/feedback'
import { useQuickAdd } from '@/hooks/use-quick-add'
import { clearScreenViews, revalidateScreenVersion } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { notifyLeagueChange, setLeagueChangesConnected } from '@/lib/league-changes'
import { subscribeLeagueVersion } from '@/lib/league-version'
import { clearPersistentCaches } from '@/lib/persistent-cache'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { findByLabel, press } from '@/tests/helpers/dom-tree'
import { rosterPlayer } from '@/tests/helpers/fixtures'

type Change = { version: string; topic: string; scope: { topics: string[] }; created_at: string }
const server = vi.hoisted(() => ({
    version: 10, changes: [] as Change[], roster: [] as string[], injury: null as string | null, balance: 100,
    reads: [] as string[], loseDropReply: false, formRead: null as Promise<void> | null, beforeOpen: () => {},
    params: { playerId: 'target' } as { playerId: string; dropPlayerId?: string; claimId?: string }, online: true,
    ir: [] as string[], locked: [] as string[], claim: null as Record<string, unknown> | null, sent: [] as Record<string, unknown>[], answer: async () => new Response('{}'),
    league: { id: 'league', roster_size: 2, ir_slots: 1, taxi_slots: 1, status: 'active', waiver_mode: 'faab', timezone: 'America/New_York' },
}))
const leagueAtStart = server.league
const limits = { rosterSize: 2, irSlots: 1, taxiSlots: 1 }

vi.mock('@/lib/navigation', () => ({ useLocalSearchParams: () => server.params, useRouter: () => ({ replace: vi.fn() }), useIsFocused: () => true }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: server.league }) }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ui/Sheet', async () => {
    const Host = (await import('@/tests/helpers/mock-host')).mockHost('Sheet')
    return { Sheet: ({ visible, ...props }: { visible: boolean }) => visible ? createElement(Host, props) : null }
})
vi.mock('@/lib/supabase', async () => {
    const supabase = (await import('@supabase/supabase-js')).createClient('http://127.0.0.1:54321', 'key', { global: { fetch: (input, init) => fetch(input, init) } })
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { access_token: 'token', user: { id: 'account' } } }, error: null } as never)
    return { supabase, readStoredAuthState: () => ({ session: null, status: 'missing' }) }
})

const row = (name: string) => {
    const base = rosterPlayer({ id: name })
    return { ...base, member_id: 'member', is_on_ir: server.ir.includes(name),
        assetLocks: server.locked.includes(name) ? [{ assetKind: 'player', assetId: `player-${name}`, sourceKind: 'trade', sourceId: 'trade', reason: 'trade' }] : [],
        players: { ...base.players, id: `player-${name}`, display_name: `Player ${name}`, injury_status: server.ir.includes(name) ? 'Out' : null } }
}
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
function change(topic: string, apply: () => void) {
    apply()
    server.version += 1
    server.changes.push({ version: String(server.version), topic, scope: { topics: [topic] }, created_at: new Date().toISOString() })
}

async function network(input: RequestInfo | URL, init?: RequestInit) {
    const url = input instanceof Request ? input.url : String(input)
    const name = new URL(url).pathname.split('/').at(-1)!
    if (name === 'version') return json({ version: String(server.version), changes: server.changes })
    if (name === 'league_seasons') return json({ id: 'season' })
    if (name === 'roster_players') return json(url.includes('locked_until_slate_end') ? [{ locked_until_slate_end: false }] : server.roster.map(row))
    if (name === 'drop_player_atomic') {
        change('roster', () => { server.roster = server.roster.filter(id => id !== 'A') })
        if (server.loseDropReply) throw new TypeError('Failed to fetch')
        return json(null)
    }
    if (name === 'roster-hold-check') { server.reads.push(name); return json({ conflicts: [] }) }
    if (name === 'league_members') return json([{ id: 'member', user_id: 'account' }])
    if (url.includes('/claims')) { server.sent.push(JSON.parse(String(init?.body))); return server.answer() }
    if (name !== 'view_claim_editor') return json([])
    server.reads.push(name)
    if (server.reads.filter(read => read === name).length > 1) await server.formRead
    return json({
        context: { seasonId: 'season' }, player: { id: 'target', display_name: 'Target Player', position: 'PG', injury_status: server.injury },
        roster: server.roster.map(row), claims: server.claim ? [server.claim] : [], priority: 1, clearsAt: null, members: [{ id: 'member', user_id: 'account' }], taxiExitIds: [],
        transactionState: { faabBalance: server.balance, weeklyAddCount: 0, weeklyAddLimit: 4 },
    })
}

function Players() {
    const [claiming, setClaiming] = useState(false)
    const pickup = useQuickAdd({ memberId: 'member', leagueId: 'league', limits, onChanged: vi.fn(), onClaimInstead: () => { server.beforeOpen(); setClaiming(true) } })
    return <FeedbackProvider>
        {claiming ? <ClaimPlayerScreen /> : <button onClick={() => void pickup.handleClaim({ id: 'target', display_name: 'Target Player' })}>Claim</button>}
        <QuickAddModals quickAdd={pickup} memberId="member" limits={limits} />
    </FeedbackProvider>
}

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement
const dropRow = (id: string) => document.getElementById(`claim-drop-${id}`) as HTMLButtonElement
async function setOnline(online: boolean) {
    server.online = online
    await act(async () => { window.dispatchEvent(new Event(online ? 'online' : 'offline')) })
}
const submit = () => screen.getByLabelText(server.claim ? 'Save waiver claim' : 'Submit waiver claim') as HTMLButtonElement
const canSubmit = () => waitFor(() => expect(submit().disabled).toBe(false))
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
const drops = () => [...document.querySelectorAll('[id^="claim-drop-"]')].map(node => node.id.slice('claim-drop-'.length))
async function pressClaim() {
    render(<Players />)
    await act(async () => { fireEvent.click(screen.getByText('Claim')) })
}
/** Live updates are on and were just checked, but the next change has not reached this device. */
async function connect() {
    setLeagueChangesConnected('league', true)
    notifyLeagueChange('league', { topic: 'version', scopes: null, version: '10', changes: [] })
    await revalidateScreenVersion(screenScope('home', 'league', 'member'))
}

const live = (topic: string, apply: () => void) => act(async () => {
    change(topic, apply)
    notifyLeagueChange('league', { topic: 'version', scopes: null, version: String(server.version), changes: server.changes })
})
// A failed send also shows its error as an alert at the top.
const notice = () => screen.queryByTestId('claim-undone-choice')?.querySelector('[role="alert"]')?.textContent ?? null
const says = (text: string) => waitFor(() => expect(notice() ?? '').toContain(text))
async function openForm(kind: 'new claim' | 'edit') {
    if (kind === 'edit') {
        server.claim = { id: 'claim', playerId: 'target', status: 'pending', bidAmount: 7, dropPlayerId: server.ir[0] ? `player-${server.ir[0]}` : null, toIr: server.ir.length > 0, toTaxi: false, processDate: null }
        server.params = { playerId: 'target', claimId: 'claim' }
    }
    await connect()
    render(<FeedbackProvider><ClaimPlayerScreen /></FeedbackProvider>)
    await canSubmit()
    fireEvent.change(field('FAAB bid amount'), { target: { value: '25' } })
}

let stop = () => {}
beforeEach(() => {
    setSessionOwner(null)
    clearPersistentCaches()
    setSessionOwner('account')
    clearScreenViews()
    Object.assign(server, { version: 10, changes: [], roster: ['A', 'B'], injury: null, balance: 100, reads: [], loseDropReply: false, formRead: null, beforeOpen: () => {}, params: { playerId: 'target' }, online: true, ir: [], locked: [], claim: null, sent: [], answer: async () => json({}), league: leagueAtStart })
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => server.online)
    vi.stubGlobal('fetch', vi.fn(network))
    stop = subscribeLeagueVersion('league', () => {})
})
afterEach(() => { stop(); cleanup(); setLeagueChangesConnected('league', false); vi.unstubAllGlobals() })

it('fills in the form from the press read, and waits for the form\'s own read before its controls and Submit', async () => {
    const reply = Promise.withResolvers<void>()
    server.formRead = reply.promise
    await pressClaim()
    await waitFor(() => expect(server.reads).toHaveLength(3))
    expect(screen.getByText('Target Player')).toBeTruthy()
    expect(drops()).toEqual(['A', 'B'])
    await settle()
    expect([dropRow('A').disabled, field('FAAB bid amount').readOnly, submit().disabled]).toEqual([true, true, true])
    await act(async () => reply.resolve())
    await canSubmit()
    expect([dropRow('A').disabled, field('FAAB bid amount').readOnly]).toEqual([false, false])
    expect(server.reads.toSorted()).toEqual(['roster-hold-check', 'view_claim_editor', 'view_claim_editor'])
})

it('takes no drop, bid or IR choice that the form\'s own read could then undo', async () => {
    server.injury = 'Out'
    const reply = Promise.withResolvers<void>()
    server.formRead = reply.promise
    await pressClaim()
    await waitFor(() => expect(server.reads).toHaveLength(3))
    fireEvent.click(field('Place on IR'))
    fireEvent.click(dropRow('A'))
    fireEvent.change(field('FAAB bid amount'), { target: { value: '25' } })
    expect(field('Place on IR').getAttribute('aria-checked')).toBe('true')
    expect(dropRow('A').getAttribute('aria-selected')).toBe('false')
    expect(field('FAAB bid amount').value).toBe('0')
    change('players', () => Object.assign(server, { injury: null, roster: ['B', 'C'] }))
    await act(async () => reply.resolve())
    await canSubmit()
    fireEvent.click(dropRow('B'))
    fireEvent.change(field('FAAB bid amount'), { target: { value: '25' } })
    expect(dropRow('B').getAttribute('aria-selected')).toBe('true')
    expect(field('FAAB bid amount').value).toBe('25')
})

it('says so when the drop it was opened with has left the roster since the press', async () => {
    server.params = { playerId: 'target', dropPlayerId: 'player-A' }
    server.beforeOpen = () => change('roster', () => { server.roster = ['B', 'C'] })
    await pressClaim()
    await waitFor(() => expect(screen.getByLabelText('Retry waiver claim load')).toBeTruthy())
    expect(submit().disabled).toBe(true)
})

it('offers Retry when the connection drops during the form\'s own read, and recovers by itself', async () => {
    const reply = Promise.withResolvers<void>()
    server.formRead = reply.promise
    await pressClaim()
    await waitFor(() => expect(server.reads).toHaveLength(3))
    await setOnline(false)
    expect(screen.getByLabelText('Retry waiver claim load')).toBeTruthy()
    expect([dropRow('A').disabled, submit().disabled]).toEqual([true, true])
    await act(async () => reply.resolve())
    await setOnline(true)
    await canSubmit()
    expect(screen.queryByLabelText('Retry waiver claim load')).toBeNull()
})

it('shows a change made between the press and the form before Submit, even when live updates have not delivered it', async () => {
    await connect()
    server.injury = 'Out'
    server.beforeOpen = () => change('players', () => Object.assign(server, { injury: null, balance: 10, roster: ['B', 'C'] }))
    await pressClaim()
    await canSubmit()
    expect(drops()).toEqual(['B', 'C'])
    expect(screen.getByText('of $10')).toBeTruthy()
    expect(screen.queryByLabelText('Place on IR')).toBeNull()
})

it('never draws the roster from before a fix whose reply was lost', async () => {
    await connect()
    Object.assign(server, { roster: ['A', 'B', 'C'], loseDropReply: true })
    const reply = Promise.withResolvers<void>()
    server.formRead = reply.promise
    await pressClaim()
    await act(async () => { await press(findByLabel(document.body, 'Drop Player A')) })
    await act(async () => { await press(findByLabel(document.body, 'Drop')) })
    await waitFor(() => expect(submit().disabled).toBe(true))
    expect(drops()).toEqual([])
    await act(async () => reply.resolve())
    await canSubmit()
    expect(drops()).toEqual(['B', 'C'])
})

it('asks the server again when the same form is reopened', async () => {
    await connect()
    server.injury = 'Out'
    const first = render(<ClaimPlayerScreen />)
    await canSubmit()
    first.unmount()
    change('players', () => { server.injury = null })
    render(<ClaimPlayerScreen />)
    await canSubmit()
    expect(screen.queryByLabelText('Place on IR')).toBeNull()
})

it('asks about trade holds again when a live change arrives while the form opens', async () => {
    await connect()
    const reply = Promise.withResolvers<void>()
    server.formRead = reply.promise
    await pressClaim()
    await waitFor(() => expect(server.reads).toContain('roster-hold-check'))
    await settle()
    change('trade', () => {})
    await act(async () => notifyLeagueChange('league', { topic: 'version', scopes: null, version: '11', changes: server.changes }))
    await act(async () => reply.resolve())
    await canSubmit()
    expect(server.reads.filter(read => read === 'roster-hold-check')).toHaveLength(2)
})

it.each(['new claim', 'edit'] as const)('names a picked drop that leaves the roster, and waits for another choice: %s', async kind => {
    await openForm(kind)
    fireEvent.click(dropRow('A'))
    await canSubmit()
    await live('roster', () => { server.roster = ['B', 'C'] })
    await says('Player A is no longer on your roster.')
    expect(submit().disabled).toBe(true)
    fireEvent.click(dropRow('B'))
    await canSubmit()
    expect(notice()).toBeNull()
    await act(async () => { fireEvent.click(submit()) })
    expect(server.sent).toMatchObject([{ dropPlayerId: 'player-B', bidAmount: 25 }])
})

it.each(['new claim', 'edit'] as const)('clears a picked drop that becomes locked and says why, and can go on without one: %s', async kind => {
    await openForm(kind)
    fireEvent.click(dropRow('A'))
    await canSubmit()
    await live('trade', () => { server.locked = ['A'] })
    await says('Player A is locked by a pending trade.')
    expect([dropRow('A').getAttribute('aria-selected'), dropRow('A').disabled, submit().disabled]).toEqual(['false', true, true])
    fireEvent.click(screen.getByText('Continue'))
    await canSubmit()
    await act(async () => { fireEvent.click(submit()) })
    expect(server.sent).toMatchObject([{ dropPlayerId: null, bidAmount: 25 }])
})

it.each(['new claim', 'edit'] as const)('says when IR stops being possible, and keeps the drop picked for it out of an active claim: %s', async kind => {
    Object.assign(server, { injury: 'Out', roster: ['A', 'I'], ir: ['I'] })
    await openForm(kind)
    if (kind === 'new claim') fireEvent.click(dropRow('I'))
    await canSubmit()
    expect(dropRow('I').getAttribute('aria-selected')).toBe('true')
    expect(field('Place on IR').getAttribute('aria-checked')).toBe('true')
    await live('roster', () => { server.injury = null })
    await says('Target Player can no longer go on IR. This claim now goes to your active roster with no drop.')
    expect([dropRow('I').getAttribute('aria-selected'), field('Place on IR').disabled, submit().disabled]).toEqual(['false', true, true])
    fireEvent.click(screen.getByText('Continue'))
    await canSubmit()
    await act(async () => { fireEvent.click(submit()) })
    expect(server.sent).toMatchObject([{ dropPlayerId: null, toIr: false }])
})

it('keeps the notice and Continue above the keyboard, and puts them back when it closes', async () => {
    const viewport = Object.assign(new EventTarget(), { width: 375, height: 762, offsetTop: 0, scale: 1 })
    vi.stubGlobal('visualViewport', viewport)
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 580, 375, 90))
    const keyboard = (next: Partial<typeof viewport>) => act(async () => { Object.assign(viewport, next); viewport.dispatchEvent(new Event('resize')) })
    const lift = () => screen.getByTestId('claim-undone-choice').style.transform
    await openForm('new claim')
    fireEvent.click(dropRow('A'))
    await keyboard({ height: 377, offsetTop: 94 })
    await live('roster', () => { server.roster = ['B', 'C'] })
    await says('Player A is no longer on your roster.')
    expect(lift()).toBe('translateY(-199px)')
    await keyboard({ offsetTop: 0 })
    expect(lift()).toBe('translateY(-293px)')
    await keyboard({ height: 762 })
    expect(lift()).toBe('')
    box.mockRestore()
})

it('says when a league setting takes away the IR spot the form had chosen', async () => {
    server.injury = 'Out'
    await openForm('new claim')
    await live('league', () => { server.league = { ...leagueAtStart, ir_slots: 0 } })
    await says('Target Player can no longer go on IR.')
    expect(submit().disabled).toBe(true)
})

it.each(['new claim', 'edit'] as const)('says nothing and keeps the choices when a live change touches none of them: %s', async kind => {
    await openForm(kind)
    fireEvent.click(dropRow('A'))
    await live('roster', () => Object.assign(server, { roster: ['A', 'C'], locked: ['C'], balance: 90 }))
    await waitFor(() => expect(drops()).toEqual(['A', 'C']))
    await canSubmit()
    expect(notice()).toBeNull()
    expect([dropRow('A').getAttribute('aria-selected'), field('FAAB bid amount').value]).toEqual(['true', '25'])
})

it.each([200, 500])('does not take the lock its own claim puts on its drop for a lost choice, unless sending it failed: %s', async status => {
    await openForm('new claim')
    fireEvent.click(dropRow('A'))
    await canSubmit()
    const reply = Promise.withResolvers<Response>()
    server.answer = () => reply.promise
    await act(async () => { fireEvent.click(submit()) })
    await waitFor(() => expect(server.sent).toHaveLength(1))
    await live('roster', () => { server.locked = ['A'] })
    await waitFor(() => expect(dropRow('A').disabled).toBe(true))
    expect(notice()).toBeNull()
    await act(async () => reply.resolve(new Response('{}', { status, headers: { 'content-type': 'application/json' } })))
    if (status === 500) await says('Player A is locked by a pending trade.')
    else await settle()
    expect(notice() === null).toBe(status === 200)
})

it('says so again after the page reloads before an answer', async () => {
    await openForm('new claim')
    fireEvent.click(dropRow('A'))
    await live('roster', () => { server.roster = ['B', 'C'] })
    await says('Player A is no longer on your roster.')
    const saved = Object.entries(sessionStorage)
    cleanup()
    for (const [key, value] of saved) sessionStorage.setItem(key, value)
    render(<FeedbackProvider><ClaimPlayerScreen /></FeedbackProvider>)
    await says('Your drop is no longer on your roster.')
    expect([submit().disabled, field('FAAB bid amount').value]).toEqual([true, '25'])
})

it('takes no choice in an edit that its own read would replace with the claim\'s saved terms', async () => {
    await openForm('edit')
    cleanup()
    await live('roster', () => { server.roster = ['A', 'C'] })
    const reply = Promise.withResolvers<void>()
    server.formRead = reply.promise
    render(<FeedbackProvider><ClaimPlayerScreen /></FeedbackProvider>)
    await settle()
    expect([dropRow('A').disabled, field('FAAB bid amount').readOnly]).toEqual([true, true])
    await act(async () => reply.resolve())
    await canSubmit()
    expect([dropRow('A').disabled, field('FAAB bid amount').value]).toEqual([false, '7'])
})

it('says so when the drop or spot a pending claim was saved with is gone as its edit opens', async () => {
    server.claim = { id: 'claim', playerId: 'target', status: 'pending', bidAmount: 7, dropPlayerId: 'player-X', dropPlayerName: 'Player X', toIr: true, toTaxi: false, processDate: null }
    server.params = { playerId: 'target', claimId: 'claim' }
    render(<FeedbackProvider><ClaimPlayerScreen /></FeedbackProvider>)
    await says('Player X is no longer on your roster. Target Player can no longer go on IR.')
    expect(submit().disabled).toBe(true)
})

it('ignores a press that began while a control was off, or on another control', async () => {
    const reply = Promise.withResolvers<void>()
    server.formRead = reply.promise
    await pressClaim()
    await waitFor(() => expect(server.reads).toHaveLength(3))
    const press = { width: 20, height: 20 }, release = { detail: 1 }
    fireEvent.pointerDown(dropRow('A'), press)
    await act(async () => reply.resolve())
    await canSubmit()
    fireEvent.click(dropRow('A'), release)
    expect(dropRow('A').getAttribute('aria-selected')).toBe('false')
    fireEvent.pointerDown(dropRow('B'), press)
    fireEvent.click(dropRow('A'), release)
    expect(dropRow('A').getAttribute('aria-selected')).toBe('false')
    fireEvent.pointerDown(dropRow('A'), press)
    fireEvent.click(dropRow('A'), release)
    expect(dropRow('A').getAttribute('aria-selected')).toBe('true')
})

it('takes a tap just outside a control, which Safari moves onto it', async () => {
    await openForm('new claim')
    vi.spyOn(dropRow('A'), 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 300, 366, 60))
    const finger = { width: 20, height: 20, clientX: 200, clientY: 363 }
    fireEvent.pointerDown(dropRow('A').parentElement!, finger)
    fireEvent.pointerUp(dropRow('A').parentElement!, finger)
    fireEvent.click(dropRow('A'), { detail: 1 })
    expect(dropRow('A').getAttribute('aria-selected')).toBe('true')
})
