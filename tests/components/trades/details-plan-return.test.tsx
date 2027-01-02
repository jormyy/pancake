// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createContext, useContext } from 'react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KeptTabs } from '@/components/navigation/KeptTabs'
import Trades from '@/components/screens/tabs/trades'
import { FeedbackProvider } from '@/components/ui/feedback'
import { rosterPlayer, trade } from '@/tests/helpers/fixtures'
import type { TradeRosterPlan } from '@/lib/trades'

const state = vi.hoisted(() => ({ account: 'account', post: vi.fn(), read: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/shared/api', () => ({ apiPost: state.post, apiReadPost: state.read }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: state.account } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: member, currentLeague: { id: 'league', status: 'active', roster_size: 1, ir_slots: 0, taxi_slots: 0 },
    memberships: [member], online: true,
}) }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({}) }))
vi.mock('@/hooks/use-trades-feed', () => ({ useTradesFeed: () => useContext(Offers) }))
vi.mock('@/hooks/use-roster-hold-ready', () => ({ useRosterHoldReady: () => true }))
vi.mock('@/lib/roster', () => ({ getRoster: async () => [rosterPlayer()] }))
vi.mock('@/lib/roster-stats', async original => ({ ...await original<object>(), getRosterStatsMaps: async () => ({}) }))

const member = { id: 'member-b', team_name: 'Team B', role: 'manager' }
const initial = trade({
    status: 'pending', completedAt: null, isMultiTeam: true,
    participants: ['member-a', member.id, 'member-c'].map((memberId, sortOrder) => ({
        memberId, teamName: `Team ${'ABC'[sortOrder]}`, sortOrder, isInitiator: sortOrder === 0,
        acceptedAt: memberId === member.id ? null : '2026-08-27T12:00:00Z',
    })),
    routedItems: [
        { kind: 'player', playerId: 'incoming', playerName: 'Ellis Ward', nbaTeam: 'BOS', position: 'SF', fromMemberId: 'member-a', toMemberId: member.id },
        { kind: 'faab', amount: 25, fromMemberId: member.id, toMemberId: 'member-c' },
        { kind: 'faab', amount: 10, fromMemberId: 'member-c', toMemberId: 'member-a' },
    ],
})
const Offers = createContext({ hasData: true, trades: [initial], isSnapshot: false, refresh: async () => {} })
const drop = () => screen.getByRole('radio', { name: 'Drop Player A at completion' })
const preview = () => act(async () => { await vi.advanceTimersByTimeAsync(150) })

beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-08-28T00:00:00Z') })
    state.account = 'account'
    state.read.mockImplementation(async (_path, { plans }: { plans: Record<string, TradeRosterPlan> }) => {
        const plan = plans[member.id]
        const dropped = plan.dropPlayerIds.includes('player-a')
        const outgoing = { playerId: 'player-a', name: 'Player A', location: 'active' }
        return { teams: [{ memberId: member.id, teamName: member.team_name, limits: { active: 1, ir: 0, taxi: 0 },
            roster: [{ playerId: 'incoming', name: 'Ellis Ward', location: 'active' }, ...dropped ? [] : [outgoing]],
            drops: dropped ? [outgoing] : [], moves: [], legal: dropped, error: dropped ? null : 'Roster full', plan }] }
    })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks() })

// Opening stats unmounts Details. Back may restore an unsent drop only for the same live offer and manager.
it.each(['same offer', 'different player', 'Undo', 'already accepted', 'another account'])('returns from player stats to trade Details: %s', async scenario => {
    const router = createMemoryRouter([
        { element: <KeptTabs />, children: [{ path: '/trades', element: <Trades /> }] },
        { path: '/player/:id', element: <main>Player stats</main> },
    ], { initialEntries: ['/trades?tab=offers&tradeId=trade-1'] })
    const show = (offer = initial, isSnapshot = false) => <Offers value={{ hasData: true, trades: [offer], isSnapshot, refresh: async () => {} }}>
        <FeedbackProvider><RouterProvider router={router} useTransitions={false} /></FeedbackProvider>
    </Offers>
    const view = render(show())
    fireEvent.click(screen.getByLabelText(/Accept trade with/))
    await preview()
    fireEvent.click(drop())
    await preview()
    expect(drop().getAttribute('aria-checked')).toBe('true')
    await act(async () => { fireEvent.click(screen.getByLabelText('Open Player A')) })
    expect(router.state.location.pathname).toBe('/player/player-a')
    expect(screen.queryByTestId('trade-legality-screen')).toBeNull()
    let offer = initial
    if (scenario === 'different player') offer = { ...offer, routedItems: offer.routedItems.map(item => item.kind === 'player' ? { ...item, playerId: 'replacement' } : item) }
    if (scenario === 'Undo') offer = { ...offer, version: 2, participants: offer.participants.map(p => p.memberId === 'member-c' ? { ...p, acceptedAt: null } : p) }
    if (scenario === 'already accepted') offer = { ...offer, participants: offer.participants.map(p => p.memberId === 'member-c' ? { ...p, acceptedAt: null } : { ...p, acceptedAt: '2026-08-27T16:00:00Z' }) }
    if (scenario === 'another account') state.account = 'other'
    state.read.mockClear()
    // The saved page can still have the old terms while the server is checking for an Undo.
    view.rerender(show(initial, true))
    await act(async () => router.navigate(-1))
    expect.soft(screen.queryByTestId('trade-legality-screen')).toBeNull()
    view.rerender(show(offer))
    await preview()
    expect(screen.getByLabelText('Back to trades')).toBeTruthy()
    if (scenario === 'same offer') {
        expect(drop().getAttribute('aria-checked')).toBe('true')
        expect(state.read).toHaveBeenCalledWith('/trades/legality', expect.objectContaining({ plans: { [member.id]: expect.objectContaining({ dropPlayerIds: ['player-a'] }) } }))
        fireEvent.click(screen.getByLabelText('Close trade review'))
    }
    expect(screen.queryByTestId('trade-legality-screen')).toBeNull()
    expect(state.post).not.toHaveBeenCalled()
})

// An accepted trade held for a roster problem has its own plan to fix. Back from stats used to reopen Details without it.
it('returns from player stats to the plan that fixes a held trade', async () => {
    const held = trade({ ...initial, status: 'accepted', vetoWindowExpiresAt: '2026-08-29T00:00:00Z',
        participants: initial.participants.map(party => ({ ...party, acceptedAt: '2026-08-27T12:00:00Z' })),
        rosterFix: { rule: 'roster_size', count: 16, limit: 15 } })
    const router = createMemoryRouter([
        { element: <KeptTabs />, children: [{ path: '/trades', element: <Trades /> }] },
        { path: '/player/:id', element: <main>Player stats</main> },
    ], { initialEntries: ['/trades?tab=offers&tradeId=trade-1'] })
    render(<Offers value={{ hasData: true, trades: [held], isSnapshot: false, refresh: async () => {} }}>
        <FeedbackProvider><RouterProvider router={router} useTransitions={false} /></FeedbackProvider>
    </Offers>)
    fireEvent.click(screen.getByRole('button', { name: 'Make it legal' }))
    await preview()
    fireEvent.click(drop())
    await preview()
    await act(async () => { fireEvent.click(screen.getByLabelText('Open Player A')) })
    expect(router.state.location.pathname).toBe('/player/player-a')
    await act(async () => router.navigate(-1))
    await preview()
    expect(drop().getAttribute('aria-checked')).toBe('true')
    expect(state.post).not.toHaveBeenCalled()
    state.post.mockResolvedValueOnce({})
    await act(async () => { fireEvent.click(screen.getByTestId('trade-confirm-accept')) })
    expect(state.post).toHaveBeenCalledExactlyOnceWith('/trades/trade-1/roster-plan', expect.objectContaining({ dropPlayerIds: ['player-a'] }))
    // Saving closes the plan and moves the trade's row, often off screen.
    expect(screen.getByText('Roster plan saved.')).toBeTruthy()
})
