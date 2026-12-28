// @vitest-environment happy-dom
import React from 'react'
import { act, render as mount, fireEvent, type RenderResult } from '@testing-library/react'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebAppShell } from '@/components/navigation/WebTabShell'

const state = vi.hoisted(() => {
    const current = { id: 'member-1', team_name: 'Team One', leagues: { id: 'league-1', name: 'Sunday Dynasty' } }
    return { current, memberships: [current], setCurrent: vi.fn() }
})

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1200, height: 900 }) }))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: 'MaterialIcons' }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({ ...state, currentLeague: state.current.leagues, membershipStatus: 'ready', isCommissioner: false }),
}))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: () => null }))

let screen: RenderResult
let router: ReturnType<typeof createMemoryRouter>
const link = () => screen.getByRole('link', { name: 'Roster' })

beforeEach(async () => {
    router = createMemoryRouter([{
        element: React.createElement(WebAppShell, null, React.createElement(Outlet)),
        children: [{ index: true, element: 'Matchup' }, { path: 'roster', element: React.createElement('h1', null, 'Roster') }],
    }])
    await act(async () => { screen = mount(React.createElement(RouterProvider, { router, useTransitions: false })) })
})
afterEach(async () => { await act(async () => screen?.unmount()); router.dispose(); vi.restoreAllMocks() })

it('commits the selected sidebar destination with the click instead of a later transition', () => {
    const roster = link()
    act(() => {
        flushSync(() => { expect(fireEvent.click(roster, { button: 0 })).toBe(false) })
        expect(screen.getByRole('heading').textContent).toBe('Roster')
    })
    expect(router.state.historyAction).toBe('REPLACE')
})

it.each([
    [{ button: 0, metaKey: true }],
    [{ button: 0, ctrlKey: true }],
    [{ button: 0, shiftKey: true }],
    [{ button: 0, altKey: true }],
    [{ button: 1 }],
])('leaves a modified or non-primary click to the browser: %j', async (press) => {
    let notPrevented = false
    await act(async () => { notPrevented = fireEvent.click(link(), press) })
    expect(notPrevented).toBe(true)
    expect(router.state.location.pathname).toBe('/')
})
