// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDeferredScreen } from '@/lib/deferred-screen'


type MarkerProps = { label: string }

function Marker({ label }: MarkerProps) {
    return React.createElement('marker', {}, label)
}

let screen: RenderResult | null = null

afterEach(async () => {
    if (screen) await act(async () => screen?.unmount())
    screen = null
    vi.restoreAllMocks()
})

describe('createDeferredScreen', () => {
    it('renders the cached component synchronously on first render after preload', async () => {
        const load = vi.fn(() => Promise.resolve({ default: Marker }))
        const Screen = createDeferredScreen<MarkerProps>(load)
        await Screen.preload()
        await act(async () => {
            screen = render(React.createElement(Screen, { label: 'cached' }))
        })
        expect(screen!.baseElement.querySelector<HTMLElement>('marker')!.textContent).toBe('cached')
        expect(load).toHaveBeenCalledTimes(1)
    })

    it('renders nothing while a cold import is pending and updates without Suspense', async () => {
        let resolve: (module: { default: typeof Marker }) => void = () => {}
        const load = vi.fn(() => new Promise<{ default: typeof Marker }>(done => { resolve = done }))
        const Screen = createDeferredScreen<MarkerProps>(load)
        await act(async () => {
            screen = render(React.createElement(Screen, { label: 'cold' }))
        })
        expect(screen!.container.innerHTML).toBe('')
        expect(load).toHaveBeenCalledTimes(1)
        await act(async () => {
            resolve({ default: Marker })
        })
        expect(screen!.baseElement.querySelector<HTMLElement>('marker')!.textContent).toBe('cold')
    })

    it('renders a preload that settles between first render and its effect', async () => {
        let resolve: (module: { default: typeof Marker }) => void = () => {}
        const load = vi.fn(() => new Promise<{ default: typeof Marker }>(done => { resolve = done }))
        const Screen = createDeferredScreen<MarkerProps>(load)
        void Screen.preload()
        // Resolving during commit lets the import settle after Screen renders but before its passive effect runs.
        function SettleOnCommit() {
            React.useLayoutEffect(() => { resolve({ default: Marker }) }, [])
            return null
        }
        const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
        environment.IS_REACT_ACT_ENVIRONMENT = false
        vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
            screen = render(React.createElement(React.Fragment, null, React.createElement(Screen, { label: 'raced' }), React.createElement(SettleOnCommit)))
            await new Promise(done => setTimeout(done, 20))
        } finally { environment.IS_REACT_ACT_ENVIRONMENT = true }
        expect(screen!.baseElement.querySelector<HTMLElement>('marker')!.textContent).toBe('raced')
    })

    it('deduplicates concurrent and repeated preloads', async () => {
        const load = vi.fn(() => Promise.resolve({ default: Marker }))
        const Screen = createDeferredScreen<MarkerProps>(load)
        await Promise.all([Screen.preload(), Screen.preload(), Screen.preload()])
        await Screen.preload()
        expect(load).toHaveBeenCalledTimes(1)
    })

    it('shows an error state and retries a rejected import', async () => {
        const load = vi.fn()
            .mockRejectedValueOnce(new Error('chunk failed'))
            .mockResolvedValueOnce({ default: Marker })
        const Screen = createDeferredScreen<MarkerProps>(load)
        await act(async () => {
            screen = render(React.createElement(Screen, { label: 'retry' }))
        })
        expect(screen!.baseElement.querySelector<HTMLElement>('[role="alert"]')!.textContent).toContain('could not load')
        await act(async () => {
            fireEvent.click(screen!.baseElement.querySelector<HTMLElement>('button')!)
        })
        expect(screen!.baseElement.querySelector<HTMLElement>('marker')!.textContent).toBe('retry')
        expect(load).toHaveBeenCalledTimes(2)
    })
})
