// @vitest-environment happy-dom
import React from 'react'
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router'
import { WebAppShell } from '@/components/navigation/WebTabShell'
import { act, fireEvent, render as renderDom, type RenderResult } from '@testing-library/react'
import { findAllByText, findAllByLabel, findByLabel } from '@/tests/helpers/dom-tree'
import { findMock, mockHost } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { controlSize, layout } from '@/constants/tokens'

const mocks = vi.hoisted(() => ({
    width: 1440, pathname: '/profile',
    league: { current: null, currentLeague: null, memberships: [], isCommissioner: false } as Record<string, unknown>,
}))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: mocks.width, height: 900 }) }))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: () => null }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => mocks.league }))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: () => null }))

let screen: RenderResult
let router: ReturnType<typeof createMemoryRouter> | undefined
const mount = async () => {
    router = createMemoryRouter([{ path: '*', element: React.createElement(WebAppShell) }], { initialEntries: [mocks.pathname] })
    await act(async () => { screen = renderDom(React.createElement(RouterProvider, { router: router! })) })
}
beforeEach(() => {
    mocks.width = 1440
    mocks.pathname = '/profile'
    mocks.league = { current: null, currentLeague: null, memberships: [], isCommissioner: false, membershipStatus: 'loading' }
})
afterEach(async () => { await act(async () => screen?.unmount()); router?.dispose(); router = undefined })

it.each([
    ['/', false, false],
    ['/league', false, true],
    ['/profile', true, false],
    ['/notification-settings', true, false],
])('links Profile from the desktop sidebar on %s', async (pathname, profileActive, leagueActive) => {
    mocks.pathname = pathname
    await mount()
    const profile = screen.getByRole('link', { name: 'Profile' })
    expect(profile.getAttribute('href')).toBe('/profile')
    expect(profile.getAttribute('aria-selected')).toBe(String(profileActive))
    expect(screen.getByRole('link', { name: 'League' }).getAttribute('aria-selected')).toBe(String(leagueActive))
})

it.each([1440, 390])('reserves the league switch geometry before identity resolves at width %s', async width => {
    mocks.width = width
    mocks.pathname = '/'
    await mount()
    expect(findAllByText(screen.baseElement, 'League unavailable')).toHaveLength(0)
    expect(findAllByText(screen.baseElement, 'Waiting for league access')).toHaveLength(0)
    // The placeholder and the loaded switch share the switch class, so the box keeps its size when identity resolves.
    const classes = (node: Element) => node.className.split(' ')
    const placeholder = [...screen.baseElement.querySelectorAll<HTMLElement>('span')].find(node => node.textContent === '\u00a0')!
    const beforeSwitch = placeholder.parentElement!.parentElement!
    const beforeWrapper = beforeSwitch.parentElement!
    const switchClass = width === 390 ? 'leagueSwitchLight' : 'leagueSwitch'
    expect(classes(beforeSwitch)).toContain(switchClass)
    mocks.league = {
        current: { id: 'member', team_name: 'A team', leagues: { name: 'A long league name that fills both lines' } },
        currentLeague: { id: 'league' }, memberships: [], isCommissioner: true,
    }
    await act(() => router!.navigate(mocks.pathname))
    const titleBox = findByLabel(screen.baseElement, 'Switch league')
    expect(classes(titleBox)).toContain(switchClass)
    expect(titleBox.parentElement!.className).toBe(beforeWrapper.className)
    expect(width === 390 ? controlSize.minTouch : layout.shell.leagueHeight).toBe(width === 390 ? 44 : 68)
})

it.each(['loading', 'available', 'signed-out'])('keeps unresolved league access neutral for %s', async membershipStatus => {
    mocks.league.membershipStatus = membershipStatus
    await mount()
    expect(findAllByText(screen.baseElement, 'League unavailable')).toHaveLength(0)
    expect(findAllByText(screen.baseElement, 'Waiting for league access')).toHaveLength(0)
    expect(findAllByText(screen.baseElement, 'No league')).toHaveLength(0)
    expect([...screen.baseElement.querySelectorAll('[aria-busy="true"]')]).toHaveLength(1)
})

it.each([
    ['empty', 'No league', 'Create or join from League'],
    ['unavailable', 'League unavailable', 'Waiting for league access'],
])('shows the confirmed league state for %s', async (membershipStatus, name, detail) => {
    mocks.league.membershipStatus = membershipStatus
    await mount()
    expect(findAllByText(screen.baseElement, name)).toHaveLength(1)
    expect(findAllByText(screen.baseElement, detail)).toHaveLength(1)
    expect([...screen.baseElement.querySelectorAll('[aria-busy="true"]')]).toHaveLength(0)
})
it.each(['/profile', '/player/player-a', '/propose-trade'])('keeps the global top bar on the pushed route %s', async pathname => {
    mocks.width = 390
    mocks.pathname = '/'
    await mount()
    expect(findAllByLabel(screen.baseElement, 'Open menu')).toHaveLength(1)
    mocks.pathname = pathname
    await act(() => router!.navigate(mocks.pathname))
    expect(findAllByLabel(screen.baseElement, 'Open menu')).toHaveLength(1)
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[aria-label="Primary"]')]).toHaveLength(1)
})

it.each([1440, 390])('keeps the route subtree mounted when authentication changes chrome at width %s', async width => {
    mocks.width = width
    let mounts = 0
    const Route = () => {
        const [value, setValue] = React.useState('')
        React.useEffect(() => { mounts += 1 }, [])
        return React.createElement(mockHost('Route'), { value, onChange: setValue })
    }
    const render = (chrome: boolean) => React.createElement(MemoryRouter, null,
        React.createElement(WebAppShell, { chrome }, React.createElement(Route)))
    await act(async () => { screen = renderDom(render(true)) })
    await act(async () => { findMock(screen.baseElement, 'Route').props.onChange('navigation state') })
    await act(async () => { screen.rerender(render(false)) })
    const paused = findMock(screen.baseElement, 'Route').props.value
    await act(async () => { screen.rerender(render(true)) })
    expect(paused).toBe('navigation state')
    expect(findMock(screen.baseElement, 'Route').props.value).toBe('navigation state')
    expect(mounts).toBe(1)
})

it('dismisses root pages when using a desktop tab link', async () => {
    mocks.pathname = '/player/player-a'
    await mount()
    for (const link of screen.getAllByRole('link')) {
        const target = link.getAttribute('href')
        await act(async () => { fireEvent.click(link) })
        expect(router!.state.location.pathname).toBe(target)
        expect(router!.state.historyAction).toBe('REPLACE')
    }
})
