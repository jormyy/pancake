import React from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ loading: false }) }))

const { useBootShellHandoff } = await import('@/hooks/use-boot-shell-handoff')

type Page = { shell: boolean; card: { hidden: boolean; cached: boolean } | null; marker: boolean; path: string; notify: () => void }

let page: Page

beforeEach(() => {
    vi.useFakeTimers()
    page = { shell: true, card: null, marker: false, path: '/', notify: () => {} }
    const card = () => page.card && { hidden: page.card.hidden, dataset: page.card.cached ? { cached: '1' } : {} }
    vi.stubGlobal('document', {
        body: {},
        documentElement: { removeAttribute: () => {} },
        getElementById: (id: string) => id === 'pancake-boot-home' ? card() : page.shell ? { remove: () => { page.shell = false } } : null,
        querySelector: () => page.marker ? {} : null,
    })
    vi.stubGlobal('window', { location: { get pathname() { return page.path } }, setTimeout, clearTimeout })
    vi.stubGlobal('MutationObserver', class {
        constructor(callback: () => void) { page.notify = callback }
        observe() {}
        disconnect() { page.notify = () => {} }
    })
})

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

function Handoff() {
    useBootShellHandoff()
    return null
}

async function mount() {
    await act(async () => { create(React.createElement(Handoff)) })
}

it('removes the shell at mount when it only shows the loading skeleton', async () => {
    page.card = { hidden: false, cached: false }
    await mount()
    expect(page.shell).toBe(false)
})

it('holds a cached card until the route marker renders', async () => {
    page.card = { hidden: false, cached: true }
    await mount()
    expect(page.shell).toBe(true)
    page.notify()
    expect(page.shell).toBe(true)
    page.marker = true
    page.notify()
    expect(page.shell).toBe(false)
})

it('releases a cached card when the app moves to another route', async () => {
    page.card = { hidden: false, cached: true }
    await mount()
    page.path = '/sign-in'
    page.notify()
    expect(page.shell).toBe(false)
})

it('releases a cached card after 1.5 seconds without the marker', async () => {
    page.card = { hidden: false, cached: true }
    await mount()
    vi.advanceTimersByTime(1499)
    expect(page.shell).toBe(true)
    vi.advanceTimersByTime(1)
    expect(page.shell).toBe(false)
})
