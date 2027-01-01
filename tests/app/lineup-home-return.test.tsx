// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { authSession } from '../helpers/auth-session'
import { saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { useScreenView } from '@/hooks/use-screen-view'

const optimize = vi.fn()
const move = vi.fn()
vi.doMock('@/lib/lineup/pins', () => ({ setLineupPlayerPin: async () => {}, optimizeLineupDate: optimize }))
vi.doMock('@/lib/lineup', async original => ({ ...await original<typeof import('@/lib/lineup')>(), setPlayerSlotMoves: move }))
vi.doMock('@/lib/navigation', () => ({ useLocalSearchParams: () => ({}), useIsFocused: () => true, useRouter: () => ({}) }))
vi.doMock('@/lib/supabase', () => ({
    readStoredAuthState: () => ({ session: authSession(boundary.owner) }),
    supabase: { auth: { getSession: async () => ({ data: { session: authSession(boundary.owner) } }) } },
}))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: { id: 'member' }, currentLeague: { id: 'league' }, membershipValidated: true, online: true,
}) }))
vi.mock('@/lib/lineup/ir-notice-read', () => ({ readAutoIrNotices: async () => ({ enabled: false, notices: [] }) }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1366, height: 768 }) }))
const { LineupEditor } = await import('@/components/screens/modals/lineup')

const date = '2026-10-27'
const home = screenScope('home', 'league', 'member', { date }, 'account')
const context = { leagueId: 'league', memberId: 'member', seasonId: 'season', weekNumber: 1, seasonYear: 2026, today: date, version: '1' }
const young = { playerId: 'young', rosterPlayerId: 'r1', displayName: 'Trae Young', position: 'PG', eligiblePositions: ['PG'], nbaTeam: 'ATL' }
const daniels = { ...young, playerId: 'daniels', rosterPlayerId: 'r2', displayName: 'Dyson Daniels' }
const lineup = (starter: typeof young, bench: typeof young) => ({ starters: [{ slotType: 'G', player: starter }], bench: [bench], benchSlots: 1, ir: [], taxi: [] })
const before = { context, selectedDate: date, myLineup: lineup(young, daniels) }
const after = { ...before, context: { ...context, version: '2' }, myLineup: lineup(daniels, young) }
const homeReads = () => boundary.read.mock.calls.filter(([scope]) => scope.screen === 'home').length
let seen: (string | undefined)[] = []

function Home() {
    const view = useScreenView<typeof before>(home)
    seen.push(view.data?.myLineup.starters[0].player.displayName)
    return null
}
// A save's own version check learns what the server stored, and so does any later check.
const stored = (...versions: string[]) => {
    boundary.server = { version: versions.at(-1)!, changes: versions.map(version => ({ version, topic: 'lineup', scope: { member_id: 'member', date }, created_at: '2026-10-27T18:00:00Z' })) }
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    vi.setSystemTime(new Date('2026-10-27T18:00:00Z'))
    seen = []
    optimize.mockReset().mockImplementation(async () => stored('2'))
    move.mockReset().mockImplementation(async () => stored('2'))
    saveScreenView(home, before, '1')
    boundary.read.mockImplementation(async scope => scope.screen === 'home' ? after
        : { context, date, ...(boundary.server ? after : before).myLineup, weekDays: [{ date, playingTeams: [] }], games: [], startedTeams: [] })
})
afterEach(cleanup)

const edit = () => act(async () => { render(<LineupEditor inline />) })
const press = (name: string) => act(async () => { fireEvent.click(screen.getByLabelText(name)) })
const openHome = () => act(async () => { cleanup(); render(<Home />) })
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1000) })

// Every return to Home after a pin showed the previous lineup first.
it.each([
    ['pin', ['Pin Dyson Daniels to start']],
    ['manual move', ['G Trae Young', 'Bench Dyson Daniels']],
])('opens Home on the lineup the server stored after a %s, from one read', async (_change, presses) => {
    await edit()
    for (const name of presses) await press(name)
    await openHome()
    await settle()
    expect(new Set(seen)).toEqual(new Set(['Dyson Daniels']))
    expect(homeReads()).toBe(1)
})

// A return while that read was on its way asked for Home again and threw the first reply away.
it('shows the first reply when Home opens before it arrives', async () => {
    const reply = held<typeof after>()
    await edit()
    const read = boundary.read.getMockImplementation()!
    boundary.read.mockImplementation(async scope => scope.screen === 'home' ? reply.promise : read(scope))
    await press('Pin Dyson Daniels to start')
    await openHome()
    await settle()
    expect(seen.at(-1)).toBe('Trae Young')
    await act(async () => reply.resolve(after))
    expect(seen.at(-1)).toBe('Dyson Daniels')
    await settle()
    expect(homeReads()).toBe(1)
})

it('does not read Home again when it already shows the change before the save replies', async () => {
    const saved = held<void>()
    optimize.mockImplementation(() => { stored('2'); return saved.promise })
    await edit()
    await press('Pin Dyson Daniels to start')
    await openHome()
    await settle()
    expect(seen.at(-1)).toBe('Dyson Daniels')
    await act(async () => saved.resolve())
    await settle()
    expect(homeReads()).toBe(1)
})

it('finds a change that was stored while the earlier reply was on its way', async () => {
    const reply = held<typeof after>()
    const latest = { ...before, context: { ...context, version: '3' } }
    await edit()
    const read = boundary.read.getMockImplementation()!
    boundary.read.mockImplementation(async scope => scope.screen === 'home' ? reply.promise : read(scope))
    await press('Pin Dyson Daniels to start')
    await openHome()
    stored('2', '3')
    boundary.read.mockImplementation(async () => latest)
    await settle()
    await act(async () => reply.resolve(after))
    await settle()
    expect(seen.at(-1)).toBe('Trae Young')
    expect(homeReads()).toBe(2)
})

it('leaves Home unread when the tab is hidden before the version check after a save answers', async () => {
    await edit()
    boundary.checks.mockImplementationOnce(() => { boundary.hidden = true })
    await press('Pin Dyson Daniels to start')
    await settle()
    expect(boundary.checks).toHaveBeenCalled()
    expect(homeReads()).toBe(0)
})
