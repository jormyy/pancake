// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { spacing } from '@/constants/tokens'

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, StyleSheet: { create: (styles: unknown) => styles } }))
vi.mock('@/components/ui/Badge', () => ({
    Badge: ({ label, size, style }: { label?: number; size: string; style: unknown }) => React.createElement('i', {
        'data-badge': String(label), 'data-size': size,
        'data-opacity': String(Object.assign({}, ...[style].flat(Infinity).filter(Boolean)).opacity ?? 1),
    }),
}))

let resized: ResizeObserverCallback[] = []
const disconnect = vi.fn()
const restores: (() => void)[] = []
afterEach(() => {
    cleanup()
    for (const restore of restores.splice(0)) restore()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    resized = []
})

function stub<K extends keyof HTMLElement>(key: K, get: (element: HTMLElement) => unknown, set?: (element: HTMLElement, value: number) => void) {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key) ?? Object.getOwnPropertyDescriptor(Element.prototype, key)
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get() { return get(this) }, set(value: number) { set?.(this, value) } })
    restores.push(() => original ? Object.defineProperty(HTMLElement.prototype, key, original) : delete (HTMLElement.prototype as Partial<HTMLElement>)[key])
}

/** A 402px track holding 800px of segments, with the selected segment at 600-700px. */
function prepareTrack(width = 402) {
    const track = { scrollLeft: 0, clientWidth: width }
    const isTrack = (element: HTMLElement) => element.getAttribute('role') === 'tablist'
    stub('clientWidth', element => isTrack(element) ? track.clientWidth : 0)
    stub('scrollWidth', element => isTrack(element) ? 800 : 0)
    stub('scrollLeft', element => isTrack(element) ? track.scrollLeft : 0, (element, value) => { if (isTrack(element)) track.scrollLeft = value })
    const rect = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function (this: Element) {
        if (this.id.endsWith('-settings')) return { left: 600 - track.scrollLeft, right: 700 - track.scrollLeft } as DOMRect
        return { left: 0, right: 0 } as DOMRect
    }
    restores.push(() => { Element.prototype.getBoundingClientRect = rect })
    vi.stubGlobal('ResizeObserver', class {
        constructor(callback: ResizeObserverCallback) { resized.push(callback) }
        observe() {}
        disconnect = disconnect
    })
    return track
}

const resize = () => act(() => { for (const callback of resized) callback([], {} as ResizeObserver) })

it('positions a deep-linked section before paint without waiting for layout events', () => {
    const track = prepareTrack()
    render(<SegmentedControl value="settings" scrollable onChange={vi.fn()}
        options={[{ value: 'standings', label: 'Standings' }, { value: 'settings', label: 'Settings' }]} />)
    expect(track.scrollLeft).toBe(700 - 402 + spacing.xl)
})

it('positions a hidden track when it becomes visible and leaves user scrolling intact', () => {
    const track = prepareTrack(0)
    const { unmount } = render(<SegmentedControl value="settings" scrollable onChange={vi.fn()} options={[{ value: 'settings', label: 'Settings' }]} />)
    expect(track.scrollLeft).toBe(0)
    track.clientWidth = 402
    resize()
    expect(track.scrollLeft).toBe(700 - 402 + spacing.xl)
    track.scrollLeft = 100
    resize()
    expect(track.scrollLeft).toBe(100)
    unmount()
    expect(disconnect).toHaveBeenCalled()
})

it('fades the edges that hide segments', () => {
    const track = prepareTrack()
    render(<SegmentedControl value="standings" scrollable onChange={vi.fn()} options={[{ value: 'standings', label: 'Standings' }]} />)
    const tablist = screen.getByRole('tablist')
    track.scrollLeft = 0
    fireEvent.scroll(tablist)
    expect(tablist.style.maskImage).toContain('calc(100% - 40px), transparent')
    track.scrollLeft = 398
    fireEvent.scroll(tablist)
    expect(tablist.style.maskImage).toBe('linear-gradient(to right, transparent, black 40px)')
    track.scrollLeft = 200
    fireEvent.scroll(tablist)
    expect(tablist.style.maskImage).toContain('transparent, black 40px, black calc')
})

it.each([0, undefined])('shows a known zero count and hides an unknown count: %s', badge => {
    render(<SegmentedControl value="traded" onChange={vi.fn()} options={[{ value: 'traded', label: 'Traded', badge, reserveBadge: true }]} />)
    const count = document.querySelector('[data-badge]')!
    expect(count.getAttribute('data-badge')).toBe(String(badge))
    expect(count.getAttribute('data-opacity')).toBe(badge === undefined ? '0' : '1')
})

it.each(['tabs', 'pills'] as const)('marks only the selected %s control', variant => {
    render(<SegmentedControl value="players" variant={variant} onChange={vi.fn()}
        options={[{ value: 'players', label: 'Players' }, { value: 'waivers', label: 'Waivers' }]} />)
    const [active, inactive] = screen.getAllByRole('tab')
    expect(active.getAttribute('aria-selected')).toBe('true')
    expect(active.className).toContain('active')
    expect(inactive.className).not.toContain('active')
})

it('keeps tab names, counts, and keyboard selection', () => {
    const onChange = vi.fn()
    render(<SegmentedControl variant="tabs" accessibilityLabel="League sections" value="standings" onChange={onChange}
        options={[{ label: 'Standings', value: 'standings' }, { label: 'Activity', value: 'activity', badge: 12 }]} />)
    const tabs = screen.getAllByRole('tab')
    expect(screen.getByRole('tablist', { name: 'League sections' })).toBeTruthy()
    expect(tabs.map(tab => tab.getAttribute('aria-label'))).toEqual(['Standings', 'Activity, 12'])
    expect(tabs.map(tab => tab.tabIndex)).toEqual([0, -1])
    expect(fireEvent.keyDown(tabs[0], { key: 'ArrowRight' })).toBe(false)
    expect(onChange).toHaveBeenCalledWith('activity')
    expect(document.querySelector('[data-badge]')!.getAttribute('data-size')).toBe('count')
})

it('keeps a no-wrap row on one line', () => {
    render(<SegmentedControl noWrap value="a" onChange={vi.fn()} options={[{ value: 'a', label: 'A' }]} />)
    expect(screen.getByRole('tablist').className).toContain('noWrap')
})
