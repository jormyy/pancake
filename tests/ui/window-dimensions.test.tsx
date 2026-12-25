// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useWindowDimensions } from '@/lib/window-dimensions'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function Probe() {
    const { width, height } = useWindowDimensions()
    return <span data-testid="size">{`${width}x${height}`}</span>
}

it('measures the visual viewport scaled out of pinch zoom and follows its resizes', () => {
    const viewport = Object.assign(new EventTarget(), { width: 195, height: 422, scale: 2 })
    vi.stubGlobal('visualViewport', viewport)
    const { getByTestId } = render(<Probe />)
    expect(getByTestId('size').textContent).toBe('390x844')
    act(() => { Object.assign(viewport, { width: 400, height: 300, scale: 1 }); viewport.dispatchEvent(new Event('resize')) })
    expect(getByTestId('size').textContent).toBe('400x300')
})

it('falls back to the document size without a visual viewport', () => {
    vi.stubGlobal('visualViewport', undefined)
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440)
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900)
    const { getByTestId } = render(<Probe />)
    expect(getByTestId('size').textContent).toBe('1440x900')
})
