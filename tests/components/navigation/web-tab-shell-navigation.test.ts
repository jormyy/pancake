// @vitest-environment happy-dom
import React from 'react'
import Module from 'node:module'
import { act, render as mount, fireEvent, type RenderResult } from '@testing-library/react'
import { mockHost } from '@/tests/helpers/mock-host'
import { elements } from '@/tests/helpers/dom-tree'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebAppShell } from '@/components/navigation/WebTabShell'

const state = vi.hoisted(() => {
    const current = { id: 'member-1', team_name: 'Team One', leagues: { id: 'league-1', name: 'Sunday Dynasty' } }
    return { pathname: '/', width: 1200, current, memberships: [current], setCurrent: vi.fn(), dismissTo: vi.fn() }
})

vi.mock('react-dom', () => ({ createPortal: (children: React.ReactNode) => children }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: state.width, height: 900 }) }))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: 'MaterialIcons' }))
vi.mock('@/lib/navigation', () => ({
    usePathname: () => state.pathname, useGlobalSearchParams: () => ({}),
    useRouter: () => ({ dismissTo: state.dismissTo, push: vi.fn(), navigate: vi.fn() }),
    Link: ({ href, onClick, children }: { href: string; onClick?: (event: unknown) => void; children: React.ReactElement<{ onClick?: (event: unknown) => void }> }) =>
        React.cloneElement(children, {
            onClick: (event: unknown) => {
                const press = event as { defaultPrevented?: boolean; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; button?: number } | undefined
                onClick?.(event)
                if (press?.defaultPrevented || press?.metaKey || press?.ctrlKey || press?.shiftKey || press?.altKey) return
                if (press?.button !== undefined && press.button !== 0) return
                state.dismissTo(href)
            },
        }),
    Navigator: 'Navigator',
}))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({ ...state, currentLeague: state.current.leagues, membershipStatus: 'ready', isCommissioner: false }),
}))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/hooks/use-boot-shell-handoff', () => ({ useBootShellHandoff: vi.fn() }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: () => null }))

let screen: RenderResult
const render = async () => {
    await act(async () => { screen = mount(React.createElement(WebAppShell, {}, React.createElement(mockHost('Content')))) })
}
const link = (label: string) => elements(screen.baseElement).filter(node => (node.tagName === 'BUTTON' || node.tagName === 'A') && node.getAttribute('aria-label') === label)[0]

beforeEach(() => {
    state.pathname = '/'
    state.width = 1200
    vi.clearAllMocks()
    const moduleLoader = Module as typeof Module & { _load: (name: string, ...args: unknown[]) => unknown }
    const originalLoad = moduleLoader._load
    vi.spyOn(moduleLoader, '_load').mockImplementation((name, ...args) => name === '@/assets/images/pancake_logo.png'
        ? 1 : originalLoad.call(moduleLoader, name, ...args))
})
afterEach(async () => { await act(async () => screen?.unmount()); vi.restoreAllMocks() })

it('navigates a primary sidebar link on a plain left click', async () => {
    await render()
    let notPrevented = true
    await act(async () => { notPrevented = fireEvent.click(link('Roster'), { button: 0 }) })
    expect(notPrevented).toBe(false)
    expect(state.dismissTo).toHaveBeenCalledOnce()
    expect(state.dismissTo).toHaveBeenCalledWith('/roster')
})

it.each([
    [{ button: 0, metaKey: true }],
    [{ button: 0, ctrlKey: true }],
    [{ button: 0, shiftKey: true }],
    [{ button: 0, altKey: true }],
    [{ button: 1 }],
])('leaves a modified or non-primary click to the browser: %j', async (press) => {
    await render()
    let notPrevented = false
    await act(async () => { notPrevented = fireEvent.click(link('Roster'), press) })
    expect(notPrevented).toBe(true)
    expect(state.dismissTo).not.toHaveBeenCalled()
})
