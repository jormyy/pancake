// @vitest-environment happy-dom
// The approved History design: "Keep criteria and scroll on return from details or a player. Reset on a fresh visit."
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider, useNavigate, useSearchParams } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KeptTabs } from '@/components/navigation/KeptTabs'
import { useTradeHistoryVisit } from '@/hooks/use-trade-history-visit'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user-1' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member-1' } }) }))

/** Trades with History as its remembered section, so its plain address shows History too. */
function Trades() {
    const navigate = useNavigate()
    const [params] = useSearchParams()
    const { visit, filters, change, open } = useTradeHistoryVisit(true, 'user-1', 'league-1', 'member-1')
    if (params.has('tradeId')) return <h1>Trade</h1>
    return <>
        <h1>History</h1>
        <input aria-label="Search" value={filters.search} onChange={event => change({ ...filters, search: event.target.value })} />
        <button onClick={() => { visit.offset = 480 }}>Scroll</button>
        <output>{visit.offset}</output>
        <button onClick={() => open('trade-1')}>Details</button>
        <button onClick={() => open('trade-1', true)}>Revalue</button>
        <button onClick={() => { void navigate('/player/7') }}>Player</button>
    </>
}

let router: ReturnType<typeof createMemoryRouter>
const heading = () => screen.getByRole('heading').textContent
const search = () => (screen.getByRole('textbox', { name: 'Search' }) as HTMLInputElement).value
const link = (to: string) => act(async () => { await router.navigate(to, { replace: true }) })
const type = (value: string) => act(async () => { fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), { target: { value } }) })
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

beforeEach(() => {
    clearSessionCaches()
    setSessionOwner('user-1')
    router = createMemoryRouter([
        { element: <KeptTabs />, children: [{ path: '/roster', element: <h1>Roster</h1> }, { path: '/trades', element: <Trades /> }] },
        { path: '/player/:id', element: <h1>Player</h1> },
    ], { initialEntries: ['/trades'] })
    render(<RouterProvider router={router} useTransitions={false} />)
})
afterEach(() => { cleanup(); router.dispose() })

const visits = [['a second plain visit', '/trades'], ['a direct History link', '/trades?tab=history']]
const pages = [['Details', 'Trade'], ['Revalue', 'Trade'], ['Player', 'Player']]
it.each(visits.flatMap(([visit, address]) => pages.map(([button, page]) => ({ visit, address, button, page }))))(
    'returns from $button to the search and position of $visit', async ({ address, button, page }) => {
        await type('doncic')
        await link('/roster')
        await link(address)
        await type('jokic')
        await press('Scroll')
        await press(button)
        expect(heading()).toBe(page)
        await act(async () => { await router.navigate(-1) })
        expect(search()).toBe('jokic')
        expect(screen.getByRole('status').textContent).toBe('480')
    })

it('keeps the search and position of the kept tab, and starts a new History link with an empty search', async () => {
    await type('jokic')
    await press('Scroll')
    await link('/roster')
    await link('/trades')
    expect(search()).toBe('jokic')
    expect(screen.getByRole('status').textContent).toBe('480')
    await link('/trades?tab=history')
    expect(search()).toBe('')
})

// Entering History from Offers gives the tab a query string; the shell returns to a plain Trades address.
it('resumes a kept search entered from the History segment, but not a new direct History visit', async () => {
    await link('/trades?tab=history')
    await type('Player')
    await press('Scroll')
    await link('/roster')
    await link('/trades')
    expect(search()).toBe('Player')
    expect(screen.getByRole('status').textContent).toBe('480')
    await link('/roster')
    await link('/trades?tab=history')
    expect(search()).toBe('')
    expect(screen.getByRole('status').textContent).toBe('0')
})
