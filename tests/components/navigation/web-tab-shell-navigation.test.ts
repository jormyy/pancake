import React from 'react'
import Module from 'node:module'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebAppShell } from '@/components/navigation/WebTabShell'

const state = vi.hoisted(() => {
    const current = { id: 'member-1', team_name: 'Team One', leagues: { id: 'league-1', name: 'Sunday Dynasty' } }
    return { pathname: '/', width: 1200, current, memberships: [current], setCurrent: vi.fn(), dismissTo: vi.fn() }
})

vi.mock('react-dom', () => ({ createPortal: (children: React.ReactNode) => children }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: state.width, height: 900 }) }))
vi.mock('react-native', () => ({
    View: 'View', Text: 'Text', Image: 'Image', Pressable: 'Pressable', ScrollView: 'ScrollView',
    Platform: { OS: 'web' }, StyleSheet: { create: (value: unknown) => value, flatten: (value: unknown) => value },
    useWindowDimensions: () => ({ width: state.width, height: 900 }),
}))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: 'MaterialIcons' }))
vi.mock('@/lib/navigation', () => ({
    usePathname: () => state.pathname, useGlobalSearchParams: () => ({}),
    useRouter: () => ({ dismissTo: state.dismissTo, push: vi.fn(), navigate: vi.fn() }),
    Link: ({ href, onPress, children }: { href: string; onPress?: (event: unknown) => void; children: React.ReactElement<{ onPress?: (event: unknown) => void }> }) =>
        React.cloneElement(children, {
            onPress: (event: unknown) => {
                const press = event as { defaultPrevented?: boolean; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; button?: number } | undefined
                onPress?.(event)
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
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let screen: ReactTestRenderer
const render = async () => {
    await act(async () => { screen = create(React.createElement(WebAppShell, {}, React.createElement('Content'))) })
}
const link = (label: string) => screen.root.findAll(node => (node.type === ('button' as React.ElementType) || node.type === ('a' as React.ElementType)) && node.props['aria-label'] === label)[0]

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
    const event: { button: number; defaultPrevented?: boolean; preventDefault: () => void } = { button: 0, preventDefault: () => { event.defaultPrevented = true } }
    await act(async () => link('Roster').props.onClick(event))
    expect(event.defaultPrevented).toBe(true)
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
    const preventDefault = vi.fn()
    await act(async () => link('Roster').props.onClick({ ...press, preventDefault }))
    expect(preventDefault).not.toHaveBeenCalled()
    expect(state.dismissTo).not.toHaveBeenCalled()
})
