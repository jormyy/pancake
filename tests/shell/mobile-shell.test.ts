// @vitest-environment happy-dom
import React from 'react'
import Module from 'node:module'
import { load as loadHtml } from 'cheerio'
import { BOOT_SHELL_HTML } from '@/constants/boot-shell'
import { act, fireEvent, type RenderResult } from '@testing-library/react'
import { renderDetached } from '@/tests/helpers/detached-render'
import { elements } from '@/tests/helpers/dom-tree'
import { findMock, mockHost } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebAppShell } from '@/components/navigation/WebTabShell'

type StackState = { stale: boolean; type: 'stack'; key: string; index: number; routeNames: string[]; routes: { key: string; name: string; params?: object }[]; preloadedRoutes: unknown[] }

const state = vi.hoisted(() => {
    const current = { id: 'member-1', team_name: 'Team One', leagues: { id: 'league-1', name: 'Sunday Dynasty', invite_code: 'SUNDAY' } }
    return {
        pathname: '/', params: {} as { tradeId?: string }, current, memberships: [current], setCurrent: vi.fn(),
        draft: null as { id: string } | null, draftChecked: false, draftError: null as string | null,
        openDraftRoom: vi.fn(), push: vi.fn(), navigate: vi.fn(), dismissTo: vi.fn(),
    }
})

vi.mock('react-dom', () => ({ createPortal: (children: React.ReactNode) => children }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/lib/navigation', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    usePathname: () => state.pathname, useGlobalSearchParams: () => state.params, useRouter: () => ({ push: state.push, navigate: state.navigate, dismissTo: state.dismissTo }), Link: mockHost('Link'),
}) })
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ ...state, currentLeague: state.current.leagues, membershipStatus: 'ready', isCommissioner: false, refresh: vi.fn() }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user-1' } }) }))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/hooks/use-browser-read-activity', () => ({ useBrowserReadActivity: () => ({ active: false, revision: 0 }) }))
vi.mock('@/hooks/use-boot-shell-handoff', () => ({ useBootShellHandoff: vi.fn() }))
vi.mock('@/hooks/use-draft-room-launcher', () => ({ useDraftRoomLauncher: () => ({
    openDraftRoom: state.openDraftRoom, draftLoading: false, draft: state.draft,
    draftChecked: state.draftChecked, draftError: state.draftError,
}) }))
vi.mock('@/lib/auth', () => ({ getProfile: vi.fn(), suspendProfileRead: vi.fn() }))
vi.mock('@/lib/profile-updates', () => ({ listenForProfileUpdates: vi.fn() }))
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: ({ visible, children, ...props }: React.PropsWithChildren<{ visible: boolean }>) => visible ? React.createElement(mockHost('Sheet'), props, children) : null }) })

let screen: RenderResult
const render = async () => {
    await act(async () => { screen = renderDetached(React.createElement(WebAppShell, {}, React.createElement(mockHost('Content')))) })
}
const controls = (label: string) => elements(screen.baseElement).filter(node => (node.tagName === 'BUTTON' || node.tagName === 'A') && node.getAttribute('aria-label') === label)

beforeEach(() => {
    state.pathname = '/'
    state.params = {}
    state.memberships = [state.current]
    state.draftChecked = false
    state.draft = null
    state.draftError = null
    vi.clearAllMocks()
    const moduleLoader = Module as typeof Module & { _load: (name: string, ...args: unknown[]) => unknown }
    const originalLoad = moduleLoader._load
    vi.spyOn(moduleLoader, '_load').mockImplementation((name, ...args) => name === '@/assets/images/pancake_logo.png'
        ? 1 : originalLoad.call(moduleLoader, name, ...args))
})
afterEach(async () => { await act(async () => screen?.unmount()); vi.restoreAllMocks() })

it('opens the switch with one league and keeps it when another league becomes available', async () => {
    await render()
    expect(controls('Switch league')).toHaveLength(1)
    expect(elements(screen.baseElement).filter(node => node.tagName === 'SPAN' && node.textContent === 'Sunday Dynasty')).toHaveLength(1)
    state.memberships = [state.current, { ...state.current, id: 'member-2', leagues: { id: 'league-2', name: 'Second League', invite_code: 'SECOND' } }]
    await act(async () => screen.rerender(React.createElement(WebAppShell)))
    expect(controls('Switch league')).toHaveLength(1)
    expect(controls('Switch league')[0].tagName).toBe('BUTTON')
})

it.each([
    '/player/123', '/lineup', '/propose-trade', '/claim-player', '/team-roster', '/change-password',
    '/commissioner-settings', '/create-league', '/join-league', '/draft', '/draft-room', '/rookie-draft-room', '/profile', '/notification-settings',
])('keeps the league header and bottom navigation on %s', async pathname => {
    state.pathname = pathname
    await render()
    expect(controls('Open menu')).toHaveLength(1)
    expect(elements(screen.baseElement).filter(node => node.getAttribute('role') === 'link')).toHaveLength(5)
    const main = elements(screen.baseElement).find(node => node.tagName === 'DIV' && node.getAttribute('role') === 'main')!
    // contentCompact pads the content below the top bar and above the bottom navigation.
    expect(String(main.className).split(' ')).toContain('contentCompact')
})

it.each(['/', '/roster', '/players', '/trades', '/league', '/bracket'])('keeps the league header on %s', async pathname => {
    state.pathname = pathname
    await render()
    expect(controls('Open menu')).toHaveLength(1)
})

it.each(['/', '/roster', '/players', '/trades', '/league'])('ignores the active bottom tab at %s', async pathname => {
    state.pathname = pathname
    await render()
    const active = elements(screen.baseElement).find(node => node.getAttribute('role') === 'link' && node.getAttribute('aria-selected') === 'true')!
    await act(async () => fireEvent.click(active))
    expect(state.push).not.toHaveBeenCalled()
    expect(state.navigate).not.toHaveBeenCalled()
    expect(state.dismissTo).not.toHaveBeenCalled()
})

it('navigates to another bottom tab without pushing a new history entry', async () => {
    await render()
    await act(async () => fireEvent.click(controls('Roster')[0]))
    expect(state.dismissTo).toHaveBeenCalledExactlyOnceWith('/roster')
    expect(state.push).not.toHaveBeenCalled()
})

it.each([
    ['/lineup', 'Roster', '/roster'],
    ['/player/123', 'Players', '/players'],
    ['/claim-player', 'Players', '/players'],
    ['/propose-trade', 'Trades', '/trades'],
    ['/team-roster', 'League', '/league'],
])('returns from %s to its selected bottom tab', async (pathname, label, href) => {
    state.pathname = pathname
    await render()
    expect(controls(label)[0].getAttribute('aria-selected')).toBe('true')
    await act(async () => fireEvent.click(controls(label)[0]))
    expect(state.dismissTo).toHaveBeenCalledExactlyOnceWith(href)
    expect(state.push).not.toHaveBeenCalled()
})

it('opens a trade with one header and restores the list header without remounting content', async () => {
    state.pathname = '/trades'
    state.params = { tradeId: 'incoming-trade' }
    await render()
    const content = findMock(screen.baseElement, 'Content')
    expect(controls('Open menu')).toHaveLength(1)
    state.params = {}
    await act(async () => screen.rerender(React.createElement(WebAppShell, {}, React.createElement(mockHost('Content')))))
    expect(controls('Open menu')).toHaveLength(1)
    expect(findMock(screen.baseElement, 'Content')).toBe(content)
    state.pathname = '/players'
    state.params = { tradeId: 'incoming-trade' }
    await act(async () => screen.rerender(React.createElement(WebAppShell)))
    expect(controls('Open menu')).toHaveLength(1)
})

it.each([
    { checked: false, draft: null, error: null, visible: true },
    { checked: true, draft: null, error: null, visible: false },
    { checked: true, draft: { id: 'draft-1' }, error: null, visible: true },
    { checked: true, draft: null, error: 'Unavailable', visible: true },
])('keeps draft and account entries under League: %j', async ({ checked, draft, error }) => {
    state.draftChecked = checked
    state.draft = draft
    state.draftError = error
    await render()
    await act(async () => fireEvent.click(controls('Open menu')[0]))
    expect(controls('Draft Room')).toHaveLength(0)
    expect(controls('Playoffs')).toHaveLength(0)
    expect(state.openDraftRoom).not.toHaveBeenCalled()
    expect(controls('Profile & settings')).toHaveLength(0)
    await act(async () => fireEvent.click(controls('League').at(-1)!))
    expect(state.dismissTo).toHaveBeenCalledWith('/league')
    expect(state.push).not.toHaveBeenCalled()
    expect(controls('Profile & settings')).toHaveLength(0)
})

it('dismisses the trade detail when its already-selected tab is tapped', async () => {
    state.pathname = '/trades'
    state.params = { tradeId: 'incoming-trade' }
    let tabs: StackState = {
        stale: false, type: 'stack', key: 'tabs', index: 1, routeNames: ['index', 'trades'],
        routes: [{ key: 'home', name: 'index' }, { key: 'trades', name: 'trades', params: state.params }],
        preloadedRoutes: [],
    }
    state.dismissTo.mockImplementation(() => {
        tabs = { ...tabs, routes: [tabs.routes[0], { ...tabs.routes[1], params: {} }] }
    })
    await render()
    await act(async () => fireEvent.click(controls('Trades')[0]))
    expect(state.dismissTo).toHaveBeenCalledExactlyOnceWith('/trades')
    expect(tabs.routes[tabs.index].params).not.toHaveProperty('tradeId')
})

it('reuses the original tabs tree after repeated root-level player visits', async () => {
    let root: StackState = {
        stale: false, type: 'stack', key: 'root', index: 0, routeNames: ['(tabs)', 'player/[id]'],
        routes: [{ key: 'original-tabs', name: '(tabs)' }], preloadedRoutes: [],
    }
    const originalTabs = root.routes[0].key
    state.navigate.mockImplementation(() => {
        root = { ...root, index: root.routes.length, routes: [...root.routes, { key: 'new-tabs', name: '(tabs)' }] }
    })
    state.dismissTo.mockImplementation(() => { root = { ...root, index: 0, routes: [root.routes[0]] } })
    state.pathname = '/player/123'
    await render()
    for (const id of ['1', '2']) {
        root = { ...root, index: root.routes.length, routes: [...root.routes, { key: `player-${id}`, name: 'player/[id]', params: { id } }] }
        await act(async () => fireEvent.click(controls('Players')[0]))
        expect(root.routes.map(route => route.name)).toEqual(['(tabs)'])
        expect(root.routes[0].key).toBe(originalTabs)
    }
})

it('names the notification settings page in the browser title', async () => {
    const page = { title: '', getElementById: () => ({}) }
    vi.stubGlobal('document', page)
    try {
        state.pathname = '/notification-settings'
        await render()
        expect(page.title).toBe('Notifications · Pancake')
    } finally { vi.unstubAllGlobals() }
})

it.each(['Join with Invite Code', 'Create a League'])('opens the existing %s flow from the single-league menu', async label => {
    vi.stubGlobal('document', { body: {}, title: '', getElementById: () => ({}), addEventListener: vi.fn(), removeEventListener: vi.fn() })
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
    try {
        await render()
        await act(async () => fireEvent.click(controls('Switch league')[0]))
        expect(controls('Switch to Sunday Dynasty')[0].getAttribute('aria-selected')).toBe('true')
        expect(controls('Join or create a league')).toHaveLength(1)
        await act(async () => fireEvent.click(controls('Join or create a league')[0]))
        await act(async () => fireEvent.click(controls(label)[0]))
        expect(state.push).toHaveBeenCalledExactlyOnceWith(label === 'Create a League' ? '/(modals)/create-league' : '/(modals)/join-league')
    } finally { vi.unstubAllGlobals() }
})

it('keeps primary navigation ordered and reachable before and after the app mounts', async () => {
    await render()
    const routes = ['/', '/roster', '/players', '/trades', '/league']
    const links = elements(screen.baseElement).filter(node => node.getAttribute('role') === 'link')
    expect(links.map(link => link.getAttribute('aria-label'))).toEqual(['Matchup', 'Roster', 'Players', 'Trades', 'League'])
    state.pathname = '/profile'
    await act(async () => screen.rerender(React.createElement(WebAppShell)))
    for (const [index, route] of routes.entries()) {
        const links = elements(screen.baseElement).filter(node => node.getAttribute('role') === 'link')
        await act(async () => fireEvent.click(links[index]))
        expect(state.dismissTo).toHaveBeenLastCalledWith(route)
    }
    state.pathname = '/'
    await act(async () => screen.rerender(React.createElement(WebAppShell)))
    const boot = loadHtml(BOOT_SHELL_HTML)
    const navigation = boot('nav[aria-label="Primary"]')
    expect(navigation).toHaveLength(2)
    navigation.each((_index, node) => {
        const links = boot(node).find('a')
        expect(links.map((_index, link) => boot(link).attr('href')).get().filter(href => routes.includes(href))).toEqual(routes)
        expect(links.filter('[aria-hidden="true"]')).toHaveLength(0)
    })
    await act(async () => fireEvent.click(controls('Open menu')[0]))
    expect(controls('Profile & settings')).toHaveLength(0)
    await act(async () => fireEvent.click(controls('League').at(-1)!))
    expect(state.dismissTo).toHaveBeenCalledWith('/league')
})

it('opens account and league settings alongside an active league invite', async () => {
    await render()
    await act(async () => fireEvent.click(controls('Open menu')[0]))
    for (const label of ['League settings', 'Invite link', 'Notification settings', 'Profile']) expect(controls(label)).toHaveLength(1)
    expect(controls('Commissioner tools')).toHaveLength(0)
    await act(async () => fireEvent.click(controls('Profile')[0]))
    expect(state.push).toHaveBeenCalledExactlyOnceWith('/profile')
    expect(controls('Invite link')).toHaveLength(0)
})

it('returns from another matchup to the own matchup through Home', async () => {
    state.pathname = '/matchup'
    await render()
    await act(async () => fireEvent.click(controls('Matchup')[0]))
    expect(state.dismissTo).toHaveBeenCalledExactlyOnceWith('/')
    expect(state.push).not.toHaveBeenCalled()
})

it('publishes the measured bottom navigation height so wrapped large-text bars clear content', async () => {
    let height = 64
    const callbacks: (() => void)[] = []
    class FakeResizeObserver {
        constructor(callback: () => void) { callbacks.push(callback) }
        observe() {}
        disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
        configurable: true,
        get() { return this.getAttribute('role') === 'navigation' ? height : 56 },
    })
    try {
        await render()
        expect(document.documentElement.style.getPropertyValue('--pancake-mobile-bottom-nav-height')).toBe('64px')
        height = 128
        await act(async () => { for (const callback of callbacks) callback() })
        expect(document.documentElement.style.getPropertyValue('--pancake-mobile-bottom-nav-height')).toBe('128px')
        await act(async () => screen.unmount())
        expect(document.documentElement.style.getPropertyValue('--pancake-mobile-bottom-nav-height')).toBe('')
    } finally {
        if (descriptor) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', descriptor)
        else Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight')
        vi.unstubAllGlobals()
    }
})
