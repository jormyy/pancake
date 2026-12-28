// @vitest-environment happy-dom
import React from 'react'
import { act, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useFittedText } from '@/components/ui/useFittedText'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
it('fits a desktop name on the first layout notification without forcing layout during navigation', async () => {
    let width = 50
    let resized = () => {}
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
        constructor(callback: () => void) { resized = callback }
        observe() {}
        disconnect = disconnect
    })
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ fontSize: '20px' } as CSSStyleDeclaration)
    const measure = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(100)
    function Name() { return React.createElement('span', { ref: useFittedText('Antetokounmpo') }, 'Antetokounmpo') }
    const screen = render(React.createElement(Name))
    expect(measure).not.toHaveBeenCalled()
    const node = screen.getByText('Antetokounmpo')
    resized()
    expect(node.style.fontSize).toBe('10px')
    width = 25
    resized()
    expect(node.style.fontSize).toBe('5px')
    await act(async () => screen.unmount())
    expect(node.style.fontSize).toBe('')
    expect(disconnect).toHaveBeenCalledOnce()
})
