// @vitest-environment happy-dom
import React from 'react'
import Module from 'node:module'
import { WebAppShell } from '@/components/navigation/WebTabShell'
import { act, render as renderDom, type RenderResult } from '@testing-library/react'
import { elements, findAllByText, findAllByLabel, findByLabel, hostParent } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock, mockHost } from '@/tests/helpers/mock-host'
import type { MockElement } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { controlSize, layout } from '@/constants/tokens'

const mocks = vi.hoisted(() => ({
    userId: 'owner-a', width: 1440, pathname: '/profile', read: vi.fn(), eq: vi.fn(), renders: [] as { owner: string; uri: unknown }[],
    league: { current: null, currentLeague: null, memberships: [], isCommissioner: false } as Record<string, unknown>,
}))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: mocks.width, height: 900 }) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('Icon') }) })
vi.mock('@/lib/navigation', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Link: mockHost('Link'), Navigator: {}, useGlobalSearchParams: () => ({}), usePathname: () => mocks.pathname, useRouter: () => ({ push: vi.fn() }) }) })
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => mocks.league }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: mocks.userId } }) }))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/hooks/use-boot-shell-handoff', () => ({ useBootShellHandoff: () => {} }))
vi.mock('@/hooks/use-draft-room-launcher', () => ({ useDraftRoomLauncher: () => ({ openDraftRoom: vi.fn(), draftLoading: false }) }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: () => ({ update: () => ({ eq: mocks.eq }) }) } }))
vi.mock('@/lib/web-push', () => ({}))
vi.mock('@/lib/auth', async original => ({ ...await original<typeof import('@/lib/auth')>(), getProfile: mocks.read }))
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: (props: { uri: unknown }) => {
    mocks.renders.push({ owner: mocks.userId, uri: props.uri })
    return React.createElement(mockHost('Avatar'), props)
} }) })

let screen: RenderResult
const mount = async () => { await act(async () => { screen = renderDom(React.createElement(WebAppShell, null, null)) }) }
beforeEach(() => {
    vi.clearAllMocks()
    const moduleLoader = Module as typeof Module & { _load: (name: string, ...args: unknown[]) => unknown }
    const originalLoad = moduleLoader._load
    vi.spyOn(moduleLoader, '_load').mockImplementation((name, ...args) => name === '@/assets/images/pancake_logo.png'
        ? 1 : originalLoad.call(moduleLoader, name, ...args))
    mocks.userId = 'owner-a'
    mocks.width = 1440
    mocks.pathname = '/profile'
    mocks.renders = []
    mocks.league = { current: null, currentLeague: null, memberships: [], isCommissioner: false, membershipStatus: 'loading' }
    mocks.read.mockResolvedValue({ avatar_url: 'a.png' })
    mocks.eq.mockResolvedValue({ error: null })
})

it.each([
    ['/', false, false],
    ['/league', false, true],
    ['/profile', true, false],
    ['/notification-settings', true, false],
])('links Profile from the desktop sidebar on %s', async (pathname, profileActive, leagueActive) => {
    mocks.pathname = pathname
    await mount()
    const link = (label: string) => elements(screen.baseElement).filter(node => (node.tagName === 'BUTTON' || node.tagName === 'A') && node.getAttribute('aria-label') === label)
    expect(link('Profile')).toHaveLength(1)
    // Link is a mock here, so read the href the sidebar passed it.
    expect((hostParent(link('Profile')[0]) as MockElement).props.href).toBe('/profile')
    expect(link('Profile')[0].getAttribute('aria-selected')).toBe(String(profileActive))
    expect(link('League')[0].getAttribute('aria-selected')).toBe(String(leagueActive))
})

it.each([1440, 390])('reserves the league switch geometry before identity resolves at width %s', async width => {
    mocks.width = width
    mocks.pathname = '/'
    await mount()
    expect(findAllByText(screen.baseElement, 'League unavailable')).toHaveLength(0)
    expect(findAllByText(screen.baseElement, 'Waiting for league access')).toHaveLength(0)
    // The placeholder and the loaded switch share the switch class, so the box keeps its size when identity resolves.
    const classes = (node: { props: { className?: string } }) => String(node.className).split(' ')
    const placeholder = [...screen.baseElement.querySelectorAll<HTMLElement>('span')].find(node => node.textContent === '\u00a0')!
    const beforeSwitch = placeholder.parentElement!.parentElement!
    const beforeWrapper = beforeSwitch.parentElement!
    const switchClass = width === 390 ? 'leagueSwitchLight' : 'leagueSwitch'
    expect(classes(beforeSwitch)).toContain(switchClass)
    mocks.league = {
        current: { id: 'member', team_name: 'A team', leagues: { name: 'A long league name that fills both lines' } },
        currentLeague: { id: 'league' }, memberships: [], isCommissioner: true,
    }
    await act(async () => screen.rerender(React.createElement(WebAppShell, null, null)))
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
    await act(async () => screen.rerender(React.createElement(WebAppShell, null, null)))
    expect(findAllByLabel(screen.baseElement, 'Open menu')).toHaveLength(1)
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[aria-label="Primary"]')]).toHaveLength(1)
})
afterEach(async () => { await act(async () => screen?.unmount()); vi.restoreAllMocks() })

it.each([1440, 390])('keeps the route subtree mounted when authentication changes chrome at width %s', async width => {
    mocks.width = width
    let mounts = 0
    const Route = () => {
        const [value, setValue] = React.useState('')
        React.useEffect(() => { mounts += 1 }, [])
        return React.createElement(mockHost('Route'), { value, onChange: setValue })
    }
    const render = (chrome: boolean) => React.createElement(WebAppShell, { chrome }, React.createElement(Route))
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
    const links = findAllMocks(screen.baseElement, 'Link')
    expect(links.length).toBeGreaterThan(0)
    for (const link of links) expect(link.props.dismissTo).toBe(true)
})
