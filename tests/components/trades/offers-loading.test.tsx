// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react'
import { createContext, useContext } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'
import Trades from '@/components/screens/tabs/trades'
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
    trades: [],
    nextCursor: null,
    hasMore: false,
    offerCounts: { incoming: 0, vetoes: 0, fixes: 0, waiting: 0, review: 0, validUntil: null },
}
const view = (data?: typeof empty, refreshing = false) => ({
    data,
    loaded: !!data,
    loading: !data,
    refreshing,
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
