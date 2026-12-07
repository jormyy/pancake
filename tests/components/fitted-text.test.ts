import React from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { useFittedText } from '@/components/ui/useFittedText'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => vi.unstubAllGlobals())

function fittedNode(base: number, clientWidth: number, measure: (size: number) => number, sizes: string[] = []) {
    let size = ''
    const node = {
        style: {} as { fontSize: string },
        clientWidth,
        scrollWidth: measure(base),
        getBoundingClientRect: () => ({ width: node.clientWidth }),
        parentElement: null,
    }
    Object.defineProperty(node.style, 'fontSize', {
        get: () => size,
        set: (value: string) => {
            sizes.push(value)
            size = value
            node.scrollWidth = measure(value.endsWith('px') ? Number.parseFloat(value) : base)
        },
    })
    return node
}

it('shrinks long names to the available web width and restores the font on disposal', async () => {
    let resized = () => {}
    const disconnect = vi.fn()
    vi.stubGlobal('document', {})
    vi.stubGlobal('getComputedStyle', () => ({ fontSize: '20px' }))
    vi.stubGlobal('ResizeObserver', class {
        constructor(callback: () => void) { resized = callback }
        observe() {}
        disconnect = disconnect
    })
    const node = fittedNode(20, 50, (size) => size * 5)
    function Name() { return React.createElement('span', { ref: useFittedText('Antetokounmpo') }, 'Antetokounmpo') }
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(Name), { createNodeMock: () => node }) })
    expect(node.style.fontSize).toBe('10px')
    node.clientWidth = 25
    resized()
    expect(node.style.fontSize).toBe('5px')
    await act(async () => screen.unmount())
    expect(node.style.fontSize).toBe('')
    expect(disconnect).toHaveBeenCalledOnce()
})

it('leaves text at its size when it fits and only subtracts the inset while overflowing', async () => {
    let resized = () => {}
    vi.stubGlobal('document', {})
    vi.stubGlobal('getComputedStyle', () => ({ fontSize: '11px' }))
    vi.stubGlobal('ResizeObserver', class {
        constructor(callback: () => void) { resized = callback }
        observe() {}
        disconnect() {}
    })
    const node = fittedNode(11, 46, (size) => size * 46 / 11)
    function Clock() { return React.createElement('span', { ref: useFittedText('Q1 8:42', true, 1) }, 'Q1 8:42') }
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(Clock), { createNodeMock: () => node }) })
    expect(node.style.fontSize).toBe('')
    resized()
    expect(node.style.fontSize).toBe('')
    node.clientWidth = 23
    resized()
    expect(node.style.fontSize).toBe(`${11 * 22 / 46}px`)
    await act(async () => screen.unmount())
    expect(node.style.fontSize).toBe('')
})

it('converges when the rendered width does not shrink linearly on the first pass', async () => {
    vi.stubGlobal('document', {})
    vi.stubGlobal('getComputedStyle', () => ({ fontSize: '10px' }))
    vi.stubGlobal('ResizeObserver', class {
        constructor(callback: () => void) { void callback }
        observe() {}
        disconnect() {}
    })
    const sizes: string[] = []
    const node = fittedNode(10, 58, (size) => size >= 10 ? 80 : size > 7 ? 60 : 57, sizes)
    function Name() { return React.createElement('span', { ref: useFittedText('V. Wembanya…') }, 'V. Wembanya…') }
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(Name), { createNodeMock: () => node }) })
    expect(sizes.filter(Boolean)).toEqual(['7.25px', '7px'])
    expect(node.style.fontSize).toBe('7px')
    expect(node.scrollWidth).toBeLessThanOrEqual(node.clientWidth)
    await act(async () => screen.unmount())
})
