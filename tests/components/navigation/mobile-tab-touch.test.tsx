// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { KeptTabs } from '@/components/navigation/KeptTabs'
import { WebAppShell } from '@/components/navigation/WebTabShell'

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 375, height: 762 }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'manager' } }) }))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/contexts/league-context', () => {
    const current = { id: 'team-1', team_name: 'E2E Team 1', leagues: { id: 'league', name: 'Sunday Dynasty' } }
    return { useLeagueContext: () => ({ current, currentLeague: current.leagues, memberships: [current], membershipStatus: 'ready' }) }
})

afterEach(cleanup)

it('leaves a visited mobile tab hidden through touch release and switches on the click', async () => {
    const router = createMemoryRouter([{
        element: <WebAppShell><KeptTabs /></WebAppShell>,
        children: [{ path: 'players', element: <h1>Players</h1> }, { path: 'league', element: <h1>League</h1> }],
    }], { initialEntries: ['/players'] })
    render(<RouterProvider router={router} useTransitions={false} />)
    try {
        const players = screen.getByRole('link', { name: 'Players' })
        const page = screen.getByRole('heading', { name: 'Players' }).closest<HTMLElement>('[data-tab]')!
        fireEvent.click(screen.getByRole('link', { name: 'League' }))
        await waitFor(() => expect(page.style.visibility).toBe('hidden'))

        // On installed iOS, revealing the destination during the tap can suppress the click.
        fireEvent.pointerDown(players, { pointerType: 'touch' })
        fireEvent.pointerUp(players, { pointerType: 'touch' })
        expect(page.style.visibility).toBe('hidden')
        expect(router.state.location.pathname).toBe('/league')
        fireEvent.click(players)
        expect(router.state.location.pathname).toBe('/players')
        expect(page.style.visibility).toBe('')
    } finally {
        router.dispose()
    }
})
