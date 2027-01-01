// @vitest-environment happy-dom
// Pressing Claim reads the roster before the form opens. The form fills in from that read, but facts can change before or
// after it opens, so only the form's own server read may turn Submit on.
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
}))
const league = { id: 'league', roster_size: 2, ir_slots: 1, taxi_slots: 1, status: 'active', waiver_mode: 'faab', timezone: 'America/New_York' }
const limits = { rosterSize: 2, irSlots: 1, taxiSlots: 1 }

vi.mock('@/lib/navigation', () => ({ useLocalSearchParams: () => ({ playerId: 'target' }), useRouter: () => ({ replace: vi.fn() }), useIsFocused: () => true }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: league }) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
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
    return { ...base, member_id: 'member', players: { ...base.players, display_name: `Player ${name}` } }
}
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
function change(topic: string, apply: () => void) {
    apply()
    server.version += 1
    server.changes.push({ version: String(server.version), topic, scope: { topics: [topic] }, created_at: new Date().toISOString() })
}

async function network(input: RequestInfo | URL) {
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
    if (name !== 'view_claim_editor') return json([])
    server.reads.push(name)
    if (server.reads.filter(read => read === name).length > 1) await server.formRead
    return json({
        context: { seasonId: 'season' }, player: { id: 'target', display_name: 'Target Player', position: 'PG', injury_status: server.injury },
        roster: server.roster.map(row), claims: [], priority: 1, clearsAt: null, members: [{ id: 'member', user_id: 'account' }], taxiExitIds: [],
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

const submit = () => screen.getByLabelText('Submit waiver claim') as HTMLButtonElement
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

let stop = () => {}
beforeEach(() => {
    setSessionOwner(null)
    clearPersistentCaches()
    setSessionOwner('account')
    clearScreenViews()
    Object.assign(server, { version: 10, changes: [], roster: ['A', 'B'], injury: null, balance: 100, reads: [], loseDropReply: false, formRead: null, beforeOpen: () => {} })
    vi.stubGlobal('fetch', vi.fn(network))
    stop = subscribeLeagueVersion('league', () => {})
})
afterEach(() => { stop(); cleanup(); setLeagueChangesConnected('league', false); vi.unstubAllGlobals() })

it('fills in the form from the press read, and waits for the form\'s own read before Submit', async () => {
    const reply = Promise.withResolvers<void>()
    server.formRead = reply.promise
    await pressClaim()
    await waitFor(() => expect(server.reads).toHaveLength(3))
    expect(screen.getByText('Target Player')).toBeTruthy()
    expect(drops()).toEqual(['A', 'B'])
    fireEvent.change(screen.getByLabelText('FAAB bid amount'), { target: { value: '25' } })
    await settle()
    expect(submit().disabled).toBe(true)
    await act(async () => reply.resolve())
    await canSubmit()
    expect((screen.getByLabelText('FAAB bid amount') as HTMLInputElement).value).toBe('25')
    expect(server.reads.toSorted()).toEqual(['roster-hold-check', 'view_claim_editor', 'view_claim_editor'])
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
