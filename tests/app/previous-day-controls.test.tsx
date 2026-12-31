// @vitest-environment happy-dom
// Intent: after midnight the main tabs keep showing yesterday's saved screen. Its rows must not change today's roster,
// but Retry and every way off the screen must still work. These tests press the real controls of the real screens.
import { boundary, held } from '../helpers/screen-view-boundary'
import { homePayload, lineup } from '../helpers/home-view-fixture'
import { memberTransactionState, rosterPlayer } from '../helpers/fixtures'
import { Suspense } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import type { StandingRow } from '@/lib/scoring'

const today = '2026-10-28'
const yesterday = '2026-10-27'
const phone = 390
const desktop = 1440
const context = { leagueId: 'league', memberId: 'member', seasonId: 'season', today: yesterday }

const app = vi.hoisted(() => {
    const league = {
        id: 'league', status: 'active', timezone: 'America/New_York', roster_size: 3, ir_slots: 1, taxi_slots: 1, scoring_settings: { points: 1 },
    }
    return { width: 390, league, member: { id: 'member', team_name: 'Comets', role: 'manager', leagues: league } }
})
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: boundary.owner } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: app.member, memberships: [app.member], currentLeague: app.league, membershipValidated: true, online: boundary.online,
}) }))
const roster = vi.hoisted(() => ({
    rows: [] as import('@/lib/roster').RosterPlayer[], lock: vi.fn<() => Promise<string | null>>(), write: vi.fn<(...change: unknown[]) => Promise<void>>(),
}))
vi.mock('@/lib/roster', async original => ({
    ...await original<typeof import('@/lib/roster')>(),
    getRoster: async () => roster.rows,
    toggleIR: (id: string, onIR: boolean) => roster.write(onIR ? 'to IR' : 'from IR', id),
    toggleTaxi: (id: string) => roster.write('from taxi', id),
    dropPlayer: (id: string) => roster.write('drop', id),
    activateRosterPlayerWithOverflow: (id: string, _from: string, freed: string, how: string) => roster.write(`${how} and activate`, freed, id),
}))
vi.mock('@/lib/roster-locks', () => ({ getRosterStatusChangeLockMessage: roster.lock }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: app.width, height: 844 }) }))
vi.mock('@/components/league/prefetchLeagueViews', () => ({ prefetchLeagueViews: () => undefined }))

let router: ReturnType<typeof createMemoryRouter>
const address = () => router.state.location.pathname + router.state.location.search
const readsOf = (name: string) => boundary.read.mock.calls.filter(([scope]) => scope.screen === name)
const dated = () => screen.queryAllByRole('status').some(node => node.textContent?.includes('Oct 27, 2026'))
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const press = (control: HTMLElement) => act(async () => {
    fireEvent.pointerDown(control)
    fireEvent.pointerUp(control)
    fireEvent.click(control)
})

async function open(path: '/' | '/roster' | '/league', width: number) {
    app.width = width
    vi.doUnmock('@/lib/navigation')
    const { KeptTabs } = await import('@/components/navigation/KeptTabs')
    const { LeagueAccessNotice } = await import('@/components/LeagueAccessNotice')
    const { FeedbackProvider } = await import('@/components/ui/feedback')
    const { default: Page } = path === '/' ? await import('@/app/(tabs)/index')
        : path === '/roster' ? await import('@/components/screens/tabs/roster') : await import('@/components/screens/tabs/league')
    router = createMemoryRouter([
        { element: <KeptTabs />, children: [{ path, element: <Page /> }, { path: '/players', element: <h1>Players</h1> }] },
        { path: '*', element: <h1>Elsewhere</h1> },
    ], { initialEntries: [path] })
    await act(async () => { render(<FeedbackProvider><Suspense><LeagueAccessNotice /><RouterProvider router={router} useTransitions={false} /></Suspense></FeedbackProvider>) })
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-28T14:00:00Z'))
    boundary.read.mockRejectedValue(new Error('The connection dropped.'))
    roster.lock.mockReset().mockResolvedValue(null)
    roster.write.mockReset().mockResolvedValue()
})
afterEach(() => { cleanup(); router.dispose() })

const team = (memberId: string, teamName: string): StandingRow => ({
    memberId, teamName, wins: 3, losses: 1, ties: 0, pointsFor: 410.2, pointsAgainst: 380.5, maxPointsFor: 502.7,
})
function saveStandings() {
    saveScreenView(screenScope('league', 'league', 'member', { date: yesterday, tab: 'results', limit: 20 }),
        { context, standings: [team('member', 'Comets'), team('rival', 'Brooklyn')] }, '3')
}

it.each([phone, desktop])('retries yesterday’s standings at width %i and shows today’s', async width => {
    saveStandings()
    await open('/league', width)
    expect(dated()).toBe(true)
    boundary.read.mockResolvedValue({ context: { ...context, today }, standings: [team('member', 'Comets'), team('rival', 'Queens')] })
    await press(button(/^Standings refresh failed.*retry/i))
    expect(screen.getByText('Queens')).toBeTruthy()
    expect(dated()).toBe(false)
})

it.each([
    [phone, 'Picks', 'picks'], [phone, 'Draft', 'draft'], [phone, 'History', 'seasons'], [phone, 'Activity', 'history'], [phone, 'Settings', 'settings'],
    [desktop, 'Picks', 'picks'], [desktop, 'Draft', 'draft'], [desktop, 'History', 'seasons'], [desktop, 'Activity', 'history'], [desktop, 'Settings', 'settings'],
])('opens a League tool from yesterday’s standings at width %i: %s', async (width, label, tab) => {
    saveStandings()
    await open('/league', width)
    await press(button(label))
    expect(address()).toBe(`/league?tab=${tab}`)
    expect(screen.getByRole('tabpanel').getAttribute('aria-label')).toBe(`${label} league section`)
    await press(button('League sections'))
    expect(screen.getByText('Brooklyn')).toBeTruthy()
})

it('changes League section by press or arrow key, without yesterday’s standings filling the playoff bracket', async () => {
    saveStandings()
    await open('/league', phone)
    await press(screen.getByRole('tab', { name: 'Playoffs' }))
    expect(screen.getByRole('tabpanel').getAttribute('aria-label')).toBe('Playoffs league section')
    expect(screen.queryByText('Brooklyn')).toBeNull()
    expect(dated()).toBe(false)
    await press(screen.getByRole('tab', { name: 'Standings' }))
    expect(dated()).toBe(true)
    await act(async () => { fireEvent.keyDown(screen.getByRole('tab', { name: 'Standings' }), { key: 'ArrowRight' }) })
    expect(address()).toBe('/league?tab=schedule')
    await press(screen.getByRole('tab', { name: 'Standings' }))
    await press(button(/Brooklyn/))
    expect(address()).toBe('/team-roster?memberId=rival&teamName=Brooklyn')
})

function saveHome() {
    const home = homePayload(yesterday)
    home.context.today = yesterday
    home.myLineup = lineup('White')
    home.weekDays = [yesterday, today, '2026-10-29'].map((date, index) => ({ date, dayLabel: 'Day', dateNum: 27 + index, hasGames: true, isToday: !index, playingTeams: [] }))
    home.leagueMatchups = ['matchup', 'second'].map((id, index) => ({
        id, homeMemberId: `home-${id}`, awayMemberId: `away-${id}`, homeTeamName: `Home ${id}`, awayTeamName: `Away ${id}`,
        homePoints: 4, awayPoints: 3, isFinalized: false, isMine: index === 0,
    }))
    saveScreenView(screenScope('home', 'league', 'member', { date: yesterday }), home, '3')
}

it('retries yesterday’s Home and replaces it with today’s', async () => {
    saveHome()
    await open('/', phone)
    expect(dated()).toBe(true)
    expect(screen.getByText('White')).toBeTruthy()
    const current = { ...homePayload(today), myLineup: lineup('Holiday') }
    boundary.read.mockResolvedValue(current)
    await press(screen.getAllByRole('button', { name: /tap to retry/i })[0])
    expect(screen.getByText('Holiday')).toBeTruthy()
    expect(screen.queryByText('White')).toBeNull()
    expect(dated()).toBe(false)
})

it('leaves yesterday’s offline Home by day, matchup and tab without starting a read', async () => {
    boundary.online = false
    saveHome()
    await open('/', phone)
    expect(screen.getByText('White')).toBeTruthy()
    await press(button('Next matchup'))
    expect(address()).toBe(`/matchup?matchupId=second&date=${yesterday}`)
    await act(async () => { await router.navigate('/players') })
    expect(dated()).toBe(false)
    await act(async () => { await router.navigate('/') })
    expect(dated()).toBe(true)
    // Yesterday's lineup must not stand in for a day the person asks for.
    await press(button(/October 29/))
    expect(screen.queryByText('White')).toBeNull()
    expect(boundary.read).not.toHaveBeenCalled()
})

const named = (id: string, place: 'active' | 'ir' | 'taxi', injury: string | null = null) => rosterPlayer({
    id: `row-${id}`, is_on_ir: place === 'ir', is_on_taxi: place === 'taxi',
    players: { ...rosterPlayer().players, id, display_name: id, injury_status: injury },
})
const rosterView = (day: string, roster: ReturnType<typeof named>[]) => ({
    context: { ...context, today: day }, roster, picks: [], claims: [], avgMap: {}, avgStatsMap: {}, waiverPriority: 1, faabBalance: 0,
    slotPlan: { slots: [{ slotType: 'PG', slotCount: 1 }], assignments: { White: 'PG' } }, transactionState: memberTransactionState(), taxiExitPlayerIds: [],
})
function saveRoster(rows = [named('White', 'active', 'OUT'), named('Reaves', 'ir', 'OUT'), named('Rookie', 'taxi')]) {
    roster.rows = rows
    saveScreenView({ ...screenScope('roster', 'league', 'member'), params: { date: yesterday } }, rosterView(yesterday, rows), '3')
}

it.each([phone, desktop])('lets yesterday’s roster at width %i be retried and left, but not changed', async width => {
    saveRoster()
    await open('/roster', width)
    expect(dated()).toBe(true)
    const changes = [width === phone ? 'Move White to IR' : 'Move to IR White', 'Activate Reaves', 'Activate Rookie'].map(button)
    expect(changes.map(control => control.disabled)).toEqual([true, true, true])

    await press(button('Open White'))
    const sheet = within(screen.getByRole('dialog', { name: 'White' }))
    expect(sheet.queryByRole('button', { name: 'Drop White' })).toBeNull()
    expect(sheet.queryByRole('button', { name: 'Move to IR' })).toBeNull()

    // The sheet is still open when today's roster arrives. White moved to IR overnight.
    const reply = held<unknown>()
    boundary.read.mockImplementation(scope => scope.screen === 'roster' ? reply.promise : Promise.reject(new Error('The connection dropped.')))
    await press(button(/roster. tap to retry/i))
    await act(async () => reply.resolve(rosterView(today, [named('White', 'ir', 'OUT'), named('Reaves', 'active')])))
    expect(dated()).toBe(false)
    expect(sheet.getByRole('button', { name: 'Activate from IR' })).toBeTruthy()
    expect(sheet.getByRole('button', { name: 'Drop White' })).toBeTruthy()
    expect(button('Activate White').disabled).toBe(false)
    expect(roster.write).not.toHaveBeenCalled()
})

const white = named('White', 'active', 'OUT'), reaves = named('Reaves', 'ir', 'OUT'), rookie = named('Rookie', 'taxi')
const full = [white, named('James', 'active'), named('Ayton', 'active')]
const questions: { change: string; rows: ReturnType<typeof named>[]; taps: (string | RegExp)[]; sent: string[] }[] = [
    { change: 'move to IR', rows: [white], taps: [/^Move (to IR White|White to IR)$/, 'Confirm'], sent: ['to IR', 'row-White'] },
    { change: 'IR activation', rows: [white, reaves], taps: ['Activate Reaves', 'Confirm'], sent: ['from IR', 'row-Reaves'] },
    { change: 'Taxi activation', rows: [white, rookie], taps: ['Activate Rookie', 'Confirm'], sent: ['from taxi', 'row-Rookie'] },
    { change: 'IR swap', rows: [white, reaves], taps: [/^Move (to IR White|White to IR)$/, 'Swap Reaves with White', 'Move and activate'], sent: ['ir and activate', 'row-White', 'row-Reaves'] },
    { change: 'drop to activate', rows: [...full, rookie], taps: ['Activate Rookie', 'Drop White', 'Drop and activate'], sent: ['drop and activate', 'row-White', 'row-Rookie'] },
    { change: 'drop', rows: [white], taps: ['Open White', 'Drop White', 'Drop'], sent: ['drop', 'row-White'] },
    { change: 'trim', rows: [...full, named('Hayes', 'active')], taps: ['Drop White', 'Drop'], sent: ['drop', 'row-White'] },
]
/** The evening before, with its roster on screen. */
async function openEvening(rows: ReturnType<typeof named>[], width: number) {
    vi.setSystemTime(new Date('2026-10-28T03:50:00Z'))
    saveRoster(rows)
    await open('/roster', width)
    expect(dated()).toBe(false)
}
/** Midnight passes with the screen open. A phone's own timer may be late, so the focus event reports it. */
const passMidnight = () => act(async () => {
    vi.setSystemTime(new Date('2026-10-28T14:00:00Z'))
    window.dispatchEvent(new Event('focus'))
})
const refusal = 'Check your roster and try again.'

// A question names a player from the rows it was opened over. By morning that player may have moved or be playing.
it.each(questions.flatMap(question => [phone, desktop].flatMap(width => ['same day', 'today unread', 'today loaded'].map(then => ({ ...question, width, then })))),
)('answers the $change question only on the day it was asked: width $width, $then', async ({ rows, taps, sent, width, then }) => {
    await openEvening(rows, width)
    for (const name of taps.slice(0, -1)) await press(button(name))
    const confirm = within(screen.getByRole('dialog', { name: /\?$/ })).getByRole('button', { name: taps.at(-1) })
    if (then === 'today loaded') boundary.read.mockImplementation(async scope => {
        if (scope.screen === 'roster') return rosterView(today, rows)
        throw new Error('The connection dropped.')
    })
    if (then !== 'same day') {
        await passMidnight()
        expect(dated()).toBe(then === 'today unread')
    }
    await press(confirm)
    expect(roster.write.mock.calls).toEqual(then === 'same day' ? [sent] : [])
    expect(Boolean(screen.queryByText(refusal))).toBe(then !== 'same day')
})

it('asks nothing when the lock check returns after midnight, and closes yesterday’s choices', async () => {
    await openEvening([white, reaves], phone)
    await press(button('Move White to IR'))
    expect(screen.queryByRole('button', { name: 'Swap Reaves with White' })).not.toBeNull()
    const lock = held<string | null>()
    roster.lock.mockReturnValue(lock.promise)
    await press(button('Activate Reaves'))
    boundary.read.mockImplementation(async scope => {
        if (scope.screen === 'roster') return rosterView(today, [white, reaves])
        throw new Error('The connection dropped.')
    })
    await passMidnight()
    expect(screen.queryByRole('button', { name: 'Swap Reaves with White' })).toBeNull()
    await act(async () => lock.resolve(null))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(refusal)).not.toBeNull()
    expect(roster.write).not.toHaveBeenCalled()
})

it.each([
    ['Edit lineup and pins', '/lineup'],
    [/pending claims/, '/players?section=players'],
])('opens another screen from yesterday’s roster: %s', async (name, path) => {
    saveRoster()
    await open('/roster', phone)
    await press(button(name))
    expect(address()).toBe(path)
})

it('opens a player page from yesterday’s roster', async () => {
    saveRoster()
    await open('/roster', phone)
    await press(button('Open White'))
    await press(button('View White player page'))
    expect(address()).toBe('/player/White')
})
