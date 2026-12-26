// @vitest-environment happy-dom
import React from 'react'
import { act, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useFittedText } from '@/components/ui/useFittedText'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
it('shrinks long names to the available web width and restores the font on disposal', async () => {
    let width = 50
    let resized = () => {}
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
        constructor(callback: () => void) { resized = callback }
        observe() {}
        disconnect = disconnect
    })
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ fontSize: '20px' } as CSSStyleDeclaration)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(100)
    function Name() { return React.createElement('span', { ref: useFittedText('Antetokounmpo') }, 'Antetokounmpo') }
    let screen!: ReturnType<typeof render>
    await act(async () => { screen = render(React.createElement(Name)) })
    const node = screen.getByText('Antetokounmpo')
    expect(node.style.fontSize).toBe('10px')
    width = 25
    resized()
    expect(node.style.fontSize).toBe('5px')
    await act(async () => screen.unmount())
    expect(node.style.fontSize).toBe('')
    expect(disconnect).toHaveBeenCalledOnce()
})
