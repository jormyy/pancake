// @vitest-environment happy-dom
import React from 'react'
import Module from 'node:module'
import { act, render as mount, type RenderResult } from '@testing-library/react'
import { mockHost } from '@/tests/helpers/mock-host'
import { elements } from '@/tests/helpers/dom-tree'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebAppShell } from '@/components/navigation/WebTabShell'

const state = vi.hoisted(() => {
    const current = { id: 'member-1', team_name: 'Team One', leagues: { id: 'league-1', name: 'Sunday Dynasty' } }
    return { pathname: '/', params: {} as { tradeId?: string }, current, memberships: [current] }
})

vi.mock('react-dom', () => ({ createPortal: (children: React.ReactNode) => children }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: 'MaterialIcons' }))
vi.mock('@/lib/navigation', () => ({
    usePathname: () => state.pathname, useGlobalSearchParams: () => state.params,
    useRouter: () => ({ push: vi.fn(), navigate: vi.fn(), dismissTo: vi.fn() }), Link: 'Link', Navigator: 'Navigator',
}))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: state.current, memberships: state.memberships, setCurrent: vi.fn(), currentLeague: state.current.leagues,
    membershipStatus: 'ready', isCommissioner: false,
}) }))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/hooks/use-boot-shell-handoff', () => ({ useBootShellHandoff: vi.fn() }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: () => null }))

let screen: RenderResult
const render = async () => {
    await act(async () => { screen = mount(React.createElement(WebAppShell, {}, React.createElement(mockHost('Content')))) })
}
const pressables = (label: string) => elements(screen.baseElement).filter(node => (node.tagName === 'BUTTON' || node.tagName === 'A') && node.getAttribute('aria-label') === label)
const main = () => elements(screen.baseElement).find(node => node.tagName === 'DIV' && node.getAttribute('role') === 'main')
// contentCompact pads the content below the measured top bar: var(--pancake-mobile-topbar-height, calc(56px + the top inset)).
const mainClasses = () => String(main()!.className).split(' ')

beforeEach(() => {
    state.pathname = '/'
    state.params = {}
    const moduleLoader = Module as typeof Module & { _load: (name: string, ...args: unknown[]) => unknown }
    const originalLoad = moduleLoader._load
    vi.spyOn(moduleLoader, '_load').mockImplementation((name, ...args) => name === '@/assets/images/pancake_logo.png'
        ? 1 : originalLoad.call(moduleLoader, name, ...args))
})
afterEach(async () => { await act(async () => screen?.unmount()); vi.restoreAllMocks() })

it.each([
    '/player/123', '/lineup', '/propose-trade', '/claim-player', '/team-roster', '/profile', '/notification-settings',
    '/change-password', '/commissioner-settings', '/draft', '/bracket', '/timeline', '/rookie-draft-room',
])('keeps the Pancake top bar above the page header on %s', async pathname => {
    state.pathname = pathname
    await render()
    expect(pressables('Open menu')).toHaveLength(1)
    expect(elements(screen.baseElement).filter(node => node.getAttribute('data-testid') === 'back-header-inset')).toHaveLength(0)
    expect(mainClasses()).toContain('contentCompact')
    expect(elements(screen.baseElement).filter(node => node.getAttribute('role') === 'link')).toHaveLength(5)
})

it('keeps the top bar on a trade opened from Trades', async () => {
    state.pathname = '/trades'
    state.params = { tradeId: 'incoming-trade' }
    await render()
    expect(pressables('Open menu')).toHaveLength(1)
    expect(mainClasses()).toContain('contentCompact')
})

it('gives every route the same top padding for the top bar', async () => {
    await render()
    const tabPadding = main()!.className
    for (const pathname of ['/players', '/player/123', '/league', '/profile']) {
        state.pathname = pathname
        await act(async () => { screen.rerender(React.createElement(WebAppShell, {}, React.createElement(mockHost('Content')))) })
        expect(main()!.className).toBe(tabPadding)
    }
})
