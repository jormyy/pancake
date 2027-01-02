// @vitest-environment happy-dom
// Pressing a main tab starts its page's first read, which the page must then join. These tests open the real pages
// from the real tab bar, so a page that starts to ask for anything else fails here instead of quietly reading twice,
// and a page whose buttons wait for a check the press already made fails here instead of staying locked.
import { boundary, bumpView, held } from '../helpers/screen-view-boundary'
import { memberTransactionState, rosterPlayer, trade } from '../helpers/fixtures'
import { Suspense } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

const app = vi.hoisted(() => {
    const league = { id: 'league', name: 'Sunday Dynasty', status: 'active', timezone: 'America/New_York', roster_size: 3, ir_slots: 1, taxi_slots: 1, scoring_settings: { points: 1 } }
    return { width: 390, league, member: { id: 'member', team_name: 'Comets', role: 'manager', leagues: league } }
})
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: boundary.owner } }) }))
vi.mock('@/hooks/use-roster-hold-ready', () => ({ useRosterHoldReady: () => true }))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: app.member, memberships: [app.member], currentLeague: app.league, membershipValidated: true, membershipStatus: 'ready', online: true,
}) }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: app.width, height: 844 }) }))

let router: ReturnType<typeof createMemoryRouter>
afterEach(() => { cleanup(); router.dispose() })

const pages = {
    Matchup: ['/', 'home', () => import('@/app/(tabs)/index')],
    Roster: ['/roster', 'roster', () => import('@/components/screens/tabs/roster')],
    Players: ['/players', 'players', () => import('@/components/screens/tabs/players')],
    Trades: ['/trades', 'trades', () => import('@/components/screens/tabs/trades')],
    League: ['/league', 'league', () => import('@/components/screens/tabs/league')],
    Profile: ['/profile', 'profile', () => import('@/components/screens/tabs/profile')],
} as const
type Name = keyof typeof pages
const link = (name: string) => screen.getAllByRole('link', { name: new RegExp(`^${name}`) })[0]
const press = (name: string) => act(async () => {
    fireEvent.pointerDown(link(name), { isPrimary: true, button: 0, pointerType: app.width === 390 ? 'touch' : 'mouse' })
})
const lift = (name: string) => act(async () => { fireEvent.click(link(name)) })
const click = (control: HTMLElement) => act(async () => { fireEvent.click(control) })
const reads = (view: string) => boundary.read.mock.calls.filter(([scope]) => scope.screen === view)

async function start(name: Name, width: number, at = '/start') {
    app.width = width
    vi.doUnmock('@/lib/navigation')
    const { KeptTabs } = await import('@/components/navigation/KeptTabs')
    const { WebAppShell } = await import('@/components/navigation/WebTabShell')
    const { FeedbackProvider } = await import('@/components/ui/feedback')
    const { rememberLeagueTimezone } = await import('@/lib/league-timezones')
    // The replaced league context does this. Without it a press asks for the Pacific day until 3 AM Eastern.
    rememberLeagueTimezone(app.league.id, app.league.timezone)
    const [path, , load] = pages[name]
    const Page = (await load()).default
    router = createMemoryRouter([
        { element: <WebAppShell><KeptTabs /></WebAppShell>, children: [{ path: '/start', element: <h1>Start</h1> }, { path, element: <Page /> }] },
        { path: '*', element: <h1>Elsewhere</h1> },
    ], { initialEntries: [at] })
    await act(async () => { render(<FeedbackProvider><Suspense><RouterProvider router={router} useTransitions={false} /></Suspense></FeedbackProvider>) })
}

const later = new Date(Date.now() + 86_400_000).toISOString()
const open = { status: 'pending', completedAt: null, expiresAt: later } as const
const party = (memberId: string, acceptedAt: string | null) => ({ memberId, teamName: memberId, sortOrder: 0, isInitiator: false, acceptedAt, dropPlayerIds: [] })
const offers = [
    trade({ ...open, id: 'incoming', proposerMemberId: 'owls', proposerTeamName: 'Owls', recipientMemberId: 'member' }),
    trade({ ...open, id: 'outgoing', proposerMemberId: 'member', recipientMemberId: 'hawks', recipientTeamName: 'Hawks' }),
    trade({ ...open, id: 'accepted', proposerMemberId: 'owls', recipientMemberId: 'hawks', isMultiTeam: true,
        participants: [party('owls', later), party('member', later), party('hawks', null)] }),
    trade({ id: 'others', status: 'accepted', completedAt: null, vetoWindowExpiresAt: later, proposerMemberId: 'owls', recipientMemberId: 'hawks',
        routedItems: [{ kind: 'faab', amount: 5, fromMemberId: 'owls', toMemberId: 'hawks' }] }),
]
const context = { leagueId: 'league', memberId: 'member', seasonId: 'season', today: '2026-10-28', member: { role: 'manager' }, league: { timezone: app.league.timezone, trade_veto_mode: 'member_vote' } }
const answers: Record<Name, () => unknown> = {
    Matchup: async () => ({ ...(await import('../helpers/home-view-fixture')).homePayload(), leagueMatchups: ['matchup', 'second'].map((id, index) => ({
        id, homeMemberId: `home-${id}`, awayMemberId: `away-${id}`, homeTeamName: `Home ${id}`, awayTeamName: `Away ${id}`,
        homePoints: 4, awayPoints: 3, isFinalized: false, isMine: index === 0,
    })) }),
    Roster: () => ({ context, roster: [rosterPlayer()], picks: [], claims: [], avgMap: {}, avgStatsMap: {}, waiverPriority: 1, faabBalance: 0,
        slotPlan: { slots: [{ slotType: 'PG', slotCount: 1 }], assignments: {} }, transactionState: memberTransactionState(), taxiExitPlayerIds: [] }),
    Players: async () => (await import('../helpers/search-view-fixture')).searchPayload(),
    Trades: () => ({ context, trades: offers, hasMore: false, nextCursor: null, offerCounts: { incoming: 1, waiting: 2, vetoes: 1, review: 0, fixes: 0, validUntil: later } }),
    League: () => ({ context, standings: [{ memberId: 'hawks', teamName: 'Hawks', wins: 3, losses: 1, ties: 0, pointsFor: 410, pointsAgainst: 380, maxPointsFor: 500 }] }),
    Profile: () => ({ profile: { id: 'account', username: 'june', display_name: 'June Maple' }, preferences: {} }),
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const address = () => router.state.location.pathname
const decisions = () => screen.getAllByRole<HTMLButtonElement>('button', { name: /^(Accept|Reject|Counter|Withdraw|Undo|Veto|Vote)/i })
    .map(control => `${control.textContent}: ${control.disabled ? 'off' : 'on'}`).sort()
const allDecisions = (state: 'on' | 'off') => ['Accept', 'Counter', 'Reject', 'Undo acceptance', 'Vote to veto', 'Withdraw'].map(name => `${name}: ${state}`)
/** Uses the page's own buttons. Each ends on something only a working button can bring up. */
const uses: Record<Name, () => Promise<void>> = {
    Matchup: async () => { await click(button('Next matchup')); expect(address()).toBe('/matchup') },
    Roster: async () => {
        await click(button('Open Player A'))
        await click(within(screen.getByRole('dialog', { name: 'Player A' })).getByRole('button', { name: 'Drop Player A' }))
        expect(screen.getByRole('dialog', { name: /^Drop .*\?$/ })).toBeTruthy()
    },
    Players: async () => { await click(button('Claim Player A')); expect(address()).toBe('/claim-player') },
    Trades: async () => {
        expect(decisions()).toEqual(allDecisions('on'))
        await click(button(/^Reject trade with Owls/))
        expect(screen.getByRole('dialog', { name: /reject/i })).toBeTruthy()
    },
    League: async () => { await click(button(/Hawks/)); expect(address()).toBe('/team-roster') },
    Profile: async () => { await click(button('Edit')); expect(button('Save')).toBeTruthy() },
}

/** Answers one view. Claim also checks the roster before it opens its form; anything else drops. */
const serve = (view: string, reply: () => unknown) => boundary.read.mockImplementation(async scope => {
    if (scope.screen === view) return reply()
    if (scope.screen === 'claim-editor') return { context, roster: [], claims: [], taxiExitIds: [] }
    throw new Error('The connection dropped.')
})

// The phone's bar has no Profile.
it.each([
    ['Matchup', 390, 'before'], ['Roster', 390, 'before'], ['Players', 390, 'before'], ['League', 390, 'before'], ['Profile', 1440, 'before'],
    ['Trades', 390, 'before'], ['Trades', 1440, 'before'], ['Trades', 390, 'after'],
] as const)('%s at width %i has working buttons when its answer comes %s the finger lifts', async (name, width, when) => {
    const [, view] = pages[name]
    const reply = held<unknown>()
    serve(view, () => reply.promise)
    await start(name, width)
    const data = await answers[name]()
    const answer = () => act(async () => { reply.resolve(data) })
    await press(name)
    if (when === 'before') await answer()
    await lift(name)
    if (when === 'after') await answer()
    await uses[name]()
    expect(reads(view)).toHaveLength(1)
})

it('opens Trades ready, on one read, when the finger slid off its tab and came back', async () => {
    serve('trades', answers.Trades)
    await start('Trades', 390)
    await press('Trades')
    expect(address()).toBe('/start')
    await press('Trades')
    await lift('Trades')
    await uses.Trades()
    expect(reads('trades')).toHaveLength(1)
})

it('goes on to History from a link to an offer that the press already found gone', async () => {
    serve('trades', answers.Trades)
    await start('Trades', 390)
    await press('Trades')
    await act(async () => { await router.navigate('/trades?tradeId=gone') })
    expect(router.state.location.search).toBe('?tradeId=gone&tab=history')
})

it('keeps Trades decisions off when a change came between the answer and the page, until it is read', async () => {
    const changed = held<unknown>()
    serve('trades', answers.Trades)
    await start('Trades', 390)
    await press('Trades')
    await act(async () => { await bumpView('league', 'trades') })
    serve('trades', () => changed.promise)
    await lift('Trades')
    expect(decisions()).toEqual(allDecisions('off'))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
    expect(decisions()).toEqual(allDecisions('off'))
    await act(async () => { changed.resolve(answers.Trades()) })
    expect(decisions()).toEqual(allDecisions('on'))
    expect(reads('trades')).toHaveLength(2)
})

it.each([
    ['League, kept on Settings', 'League', '/league?tab=settings'],
    ['the open tab', 'Matchup', '/'],
    ['the open Profile', 'Profile', '/profile'],
] as const)('reads nothing on a press of %s', async (_, name, at) => {
    boundary.read.mockRejectedValue(new Error('The connection dropped.'))
    await start(name, 1440, at)
    if (name === 'League') await act(async () => { await router.navigate('/start') })
    boundary.read.mockClear()
    await press(name)
    expect(boundary.read).not.toHaveBeenCalled()
})
