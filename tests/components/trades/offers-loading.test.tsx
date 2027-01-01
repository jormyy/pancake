// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react'
import { createContext, useContext } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'
import Trades from '@/components/screens/tabs/trades'
import { trade } from '../../helpers/fixtures'
import type { ScreenScope } from '@/lib/cache/screen-cache'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/hooks/use-roster-hold-ready', () => ({ useRosterHoldReady: () => true }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        current: member,
        currentLeague: { id: 'league', status: 'active' },
        memberships: [member],
        online: true,
    }),
}))
vi.mock('@/hooks/use-screen-view', () => ({
    useScreenView(scope: ScreenScope | null) {
        const view = useContext(Offers)
        return scope?.params?.tab === 'offers' ? view : {}
    },
}))

const member = { id: 'member', role: 'manager', team_name: 'Comets' }
const empty = {
    context: { leagueId: 'league', memberId: member.id, member },
    trades: [] as ReturnType<typeof trade>[],
    nextCursor: null,
    hasMore: false,
    offerCounts: { incoming: 0, vetoes: 0, fixes: 0, waiting: 0, review: 0, validUntil: null },
}
const view = (data?: typeof empty, refreshing = false) => ({
    data,
    loaded: !!data,
    loading: !data,
    refreshing,
    confirmed: !!data && !refreshing,
})
const Offers = createContext(view())
const show = (value: ReturnType<typeof view>) => (
    <MemoryRouter initialEntries={['/trades']}>
        <Offers value={value}>
            <Trades />
        </Offers>
    </MemoryRouter>
)

// A late empty heading moved Propose trade under the user's finger, even with a saved page.
it.each(['cold', 'saved'])('keeps the same heading and action on a %s Offers load', (source) => {
    const tree = render(show(source === 'cold' ? view() : view(empty, true)))
    const action = screen.getByRole<HTMLButtonElement>('button', { name: 'Propose trade' })
    const heading = screen.getByRole('heading', { name: 'Checking offers…' })
    const updates = () => screen.getAllByRole('status').filter((node) => node.textContent)
    const [status] = updates()
    expect(updates()).toHaveLength(1)
    expect(status.textContent).toBe('Checking offers…')
    expect(action.disabled).toBe(source === 'cold')
    if (!action.disabled) action.focus()

    tree.rerender(show(view(empty)))
    expect(screen.getByRole('heading', { name: 'No open offers' })).toBe(heading)
    expect(screen.getByRole('button', { name: 'Propose trade' })).toBe(action)
    expect(updates()).toEqual([status])
    expect(status.textContent).toBe('No open offers')
    expect(action.disabled).toBe(false)
    if (source === 'saved') expect(document.activeElement).toBe(action)
})

// Removing the eleventh reply used to replace the entire scroller and every remaining control.
it('keeps the focused offer when eleven replies become ten', () => {
    const trades = Array.from({ length: 11 }, (_, i) => trade({ id: `reply-${i}`, status: 'pending', completedAt: null,
        proposerMemberId: `manager-${i}`, proposerTeamName: `Team ${i}`, recipientMemberId: member.id,
        routedItems: [{ kind: 'faab', amount: 25, fromMemberId: `manager-${i}`, toMemberId: member.id }] }))
    const inbox = (incoming: number) => show(view({ ...empty, trades: trades.slice(0, incoming), offerCounts: { ...empty.offerCounts, incoming } }))
    const tree = render(inbox(11))
    const reply = screen.getAllByRole('button', { name: /^Show details of trade with Team / })[0]
    reply.focus()
    tree.rerender(inbox(10))
    expect(screen.getAllByRole('button', { name: /^Show details of trade with Team / })).toHaveLength(10)
    expect(document.activeElement).toBe(reply)
})

const incoming = trade({ id: 'received', status: 'pending', completedAt: null, notes: 'Offer for Friday',
    proposerMemberId: 'manager', proposerTeamName: 'Owls', recipientMemberId: member.id,
    routedItems: [{ kind: 'faab', amount: 25, fromMemberId: 'manager', toMemberId: member.id }] })
const inbox = (offer = incoming) => show(view({ ...empty, trades: [offer], offerCounts: { ...empty.offerCounts, incoming: 1 } }))

// Closing the detail URL used to clear the analyzer opened in the same click.
it('opens Revalue from received details and returns to Offers', () => {
    render(inbox())
    fireEvent.click(screen.getByLabelText('Show details of trade with Owls'))
    fireEvent.click(screen.getByLabelText('Revalue this trade with current inputs'))
    expect(screen.getByRole('heading', { name: 'Trade value', level: 1 })).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Back to trades'))
    expect(screen.getByLabelText('Show details of trade with Owls')).toBeTruthy()
})

// An incoming edit replaces the offer id. Do not silently show the superseded terms from History.
it('announces an edited offer and reopens the new terms without keeping the old decisions', () => {
    const tree = render(inbox())
    fireEvent.click(screen.getByLabelText('Show details of trade with Owls'))
    expect(screen.getByText('Offer for Friday')).toBeTruthy()
    tree.rerender(inbox({ ...incoming, id: 'new-offer', editedFromTradeId: incoming.id, notes: 'Revised terms for Saturday' }))
    expect(screen.getByText('This offer changed. Reopen it to see the current version.')).toBeTruthy()
    expect(screen.queryByText('Offer for Friday')).toBeNull()
    expect(screen.queryByLabelText(/Accept trade/)).toBeNull()
    fireEvent.click(screen.getByLabelText('Reopen offer'))
    expect(screen.getByText('Revised terms for Saturday')).toBeTruthy()
    expect(screen.getByLabelText('Back to trades')).toBeTruthy()
})

it('follows an offer the person edited themselves to its new terms', () => {
    const own = { ...incoming, proposerMemberId: incoming.recipientMemberId, proposerTeamName: incoming.recipientTeamName, recipientMemberId: incoming.proposerMemberId, recipientTeamName: incoming.proposerTeamName }
    const tree = render(inbox(own))
    fireEvent.click(screen.getByLabelText('Show details of trade with Owls'))
    tree.rerender(inbox({ ...own, id: 'new-offer', editedFromTradeId: own.id, notes: 'Revised terms for Saturday' }))
    expect(screen.queryByText(/This offer changed/)).toBeNull()
    expect(screen.getByText('Revised terms for Saturday')).toBeTruthy()
    expect(screen.getByLabelText('Back to trades')).toBeTruthy()
})
