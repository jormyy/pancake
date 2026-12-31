// @vitest-environment happy-dom
import React, { useRef } from 'react'
import { act, render as mount, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useScrollRestoration } from '@/lib/scroll-restoration'
import { clearSessionCaches } from '@/lib/session-cache-registry'

const state = vi.hoisted(() => ({ focused: true, scrollTo: vi.fn(), scrollToOffset: vi.fn() }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => state.focused }))
let handlers: ReturnType<typeof useScrollRestoration>
let screen: RenderResult | undefined
function List({ scope, flash = false }: { scope: string; flash?: boolean }) {
    const ref = useRef(flash ? { scrollToOffset: state.scrollToOffset } : { scrollTo: state.scrollTo })
    handlers = useScrollRestoration(scope, ref, scope === 'search')
    return null
}
const scroll = (offset: number) => handlers.onScroll({ offset })
const layout = () => handlers.onViewportResize(400)
const render = async (scope = 'home', flash = false) => act(async () => {
    if (screen) screen.rerender(React.createElement(List, { scope, flash }))
    else screen = mount(React.createElement(List, { scope, flash }))
})
beforeEach(() => { clearSessionCaches(); vi.clearAllMocks(); state.focused = true })
afterEach(async () => { await act(async () => screen?.unmount()); screen = undefined })

it.each(['home', 'roster', 'players'])('restores %s to 240 after a player visit and waits for content', async scope => {
    const flash = scope === 'players'
    await render(scope, flash)
    scroll(240)
    await act(async () => screen?.unmount())
    screen = undefined
    await render(scope, flash)
    layout()
    handlers.onContentResize(500)
    scroll(0)
    expect(state.scrollTo).not.toHaveBeenCalled()
    expect(state.scrollToOffset).not.toHaveBeenCalled()
    handlers.onContentResize(1000)
    const restore = flash ? state.scrollToOffset : state.scrollTo
    expect(restore).toHaveBeenCalledExactlyOnceWith(flash ? { offset: 240, animated: false } : { y: 240, animated: false })
    handlers.onContentResize(1200)
    expect(restore).toHaveBeenCalledOnce()
    scroll(0)
    state.focused = false
    await render(scope, flash)
    state.focused = true
    await render(scope, flash)
    expect(restore).toHaveBeenLastCalledWith(flash ? { offset: 0, animated: false } : { y: 0, animated: false })
})

it('ignores hidden scroll resets and restores when a retained list regains focus', async () => {
    await render()
    layout()
    handlers.onContentResize(1000)
    scroll(240)
    state.focused = false
    await render()
    scroll(0)
    state.focused = true
    await render()
    expect(state.scrollTo).toHaveBeenLastCalledWith({ y: 240, animated: false })
})

it('isolates dates, filters, teams and signed-in accounts', async () => {
    await render('user-a:team-a:day-a')
    scroll(240)
    await render('user-a:team-a:day-b')
    layout()
    handlers.onContentResize(1000)
    expect(state.scrollTo).not.toHaveBeenCalled()
    scroll(80)
    await render('user-a:team-a:day-a')
    expect(state.scrollTo).toHaveBeenLastCalledWith({ y: 240, animated: false })
    clearSessionCaches()
    await act(async () => screen?.unmount())
    screen = undefined
    state.scrollTo.mockClear()
    await render('user-a:team-a:day-a')
    layout()
    handlers.onContentResize(1000)
    expect(state.scrollTo).not.toHaveBeenCalled()
})

it('restores the closest reachable player offset until layout catches up or the user scrolls away', async () => {
    await render('search', true)
    scroll(1200)
    await act(async () => screen?.unmount())
    screen = undefined
    await render('search', true)
    layout()
    handlers.onContentResize(1450)
    expect(state.scrollToOffset).toHaveBeenLastCalledWith({ offset: 1050, animated: false })
    scroll(1050)
    handlers.onContentResize(1650)
    expect(state.scrollToOffset).toHaveBeenLastCalledWith({ offset: 1200, animated: false })
    await act(async () => screen?.unmount())
    screen = undefined
    await render('search', true)
    layout()
    handlers.onContentResize(1500)
    scroll(1100)
    scroll(750)
    handlers.onContentResize(1700)
    expect(state.scrollToOffset).toHaveBeenLastCalledWith({ offset: 1100, animated: false })
})

it('restores a deep player return before the first resize and retires only used trailing space, not an elastic bounce', async () => {
    await render('search', true)
    const metrics = { viewportHeight: 560, contentHeight: 2674, trailingSpace: 122 }
    handlers.onScroll({ ...metrics, offset: 2100 })
    handlers.onScroll({ ...metrics, offset: 2150 })
    handlers.onScroll({ ...metrics, offset: -12 })
    await act(async () => screen?.unmount())
    screen = undefined
    await render('search', true)
    expect(state.scrollToOffset).toHaveBeenCalledWith({ offset: 2100, animated: false })
    expect(handlers.restoredSpace).toBe(108)
    handlers.onViewportResize(560)
    handlers.onContentResize(2660)
    await act(async () => handlers.onScroll({ offset: 2012, viewportHeight: 560, contentHeight: 2660 }))
    expect(handlers.restoredSpace).toBe(20)
    await act(async () => handlers.onScroll({ offset: 1980, viewportHeight: 560, contentHeight: 2572 }))
    expect(handlers.restoredSpace).toBe(0)
    await render('roster')
    expect(handlers.restoredSpace).toBe(0)
})
