// @vitest-environment happy-dom
import { fireEvent, render } from '@testing-library/react'
import { MemoryRouter, useRoutes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { WebAppShell } from '@/components/navigation/WebTabShell'
import { routes } from '@/web/routes'

const fault = vi.hoisted(() => {
    const error = new Error('Tab render failed')
    const fail = () => { throw error }
    return { error, fail, screen: vi.fn<() => string>() }
})
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: null, memberships: [] }) }))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/hooks/use-matchup-data', () => ({ useMatchupData: fault.fail }))
vi.mock('@/lib/navigation', async original => ({ ...await original<typeof import('@/lib/navigation')>(), Redirect: fault.fail }))
vi.mock('@/lib/deferred-screens', async original => ({
    ...await original<typeof import('@/lib/deferred-screens')>(),
    deferredPlayers: fault.screen, deferredLeague: fault.screen, deferredDraft: fault.screen,
    deferredProfile: fault.screen, deferredRoster: fault.screen, deferredTrades: fault.screen,
}))

function AppRoutes() {
    return useRoutes(routes[0].children!)
}

afterEach(() => vi.unstubAllGlobals())

it.each(['/', '/players', '/dynasty', '/roster', '/trades', '/league', '/profile', '/draft'])(
    'keeps the shell usable when %s throws during render', async path => {
        vi.stubGlobal('__DEV__', false)
        fault.screen.mockImplementation(fault.fail)
        const caught = vi.fn()
        const page = render(<MemoryRouter initialEntries={[path]}><WebAppShell><AppRoutes /></WebAppShell></MemoryRouter>, { onCaughtError: caught })
        try {
            expect(caught.mock.calls[0]?.[0]).toBe(fault.error)
            expect(page.getByRole('button', { name: /^(Try again|Reload)$/ })).toBeTruthy()
            fault.screen.mockReturnValue('Healthy tab')
            fireEvent.click(page.getByRole('link', { name: path === '/roster' ? 'Trades' : 'Roster' }))
            await page.findByText('Healthy tab')
        } finally { page.unmount() }
    },
)
