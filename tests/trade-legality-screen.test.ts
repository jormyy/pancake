// @vitest-environment happy-dom
import './helpers/native-component-mocks'
import React from 'react'
import { act, fireEvent, render, type RenderResult } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TradeLegalityScreen } from '@/components/trades/TradeLegalityScreen'
import { trade } from './helpers/fixtures'
import type { TradeRosterPreview } from '@/lib/trades'
import { findByTestId, textHosts } from './helpers/dom-tree'

vi.mock('@/components/ui', () => ({ ErrorBanner: 'ErrorBanner', PageHeader: 'PageHeader' }))
vi.mock('@/components/trades/TradeCard', () => ({ TradeCard: 'TradeCard' }))
vi.mock('@/components/trades/TradeRosterPlanEditor', () => ({ TradeRosterPlanEditor: 'TradeRosterPlanEditor' }))

const originalResizeObserver = globalThis.ResizeObserver

afterEach(() => {
    globalThis.ResizeObserver = originalResizeObserver
})

it.each(['propose', 'accept'] as const)('shows only the viewer status in %s', async mode => {
    const own: TradeRosterPreview = { memberId: 'member-a', teamName: 'My team', limits: { active: 1, ir: 0, taxi: 0 },
        roster: ['a', 'b'].map(playerId => ({ playerId, name: playerId, location: 'active' })), drops: [], moves: [], legal: false, error: 'Full',
        reasons: [{ memberId: 'member-a', teamName: 'My team', rule: 'active_slots', message: 'Full', suggestedMoves: [] }] }
    const other = { ...own, memberId: 'member-b', teamName: 'Other team' }
    const props = { trade: trade(), memberId: 'member-a', teams: [own, other], mode, loading: false, saving: false,
        error: null, onRetry: vi.fn(), onClose: vi.fn(), onSubmit: vi.fn(), editor: { incoming: [], roster: [],
            value: { taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: [] }, onChange: vi.fn() } }
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(TradeLegalityScreen, props)) })
    const status = () => textHosts(findByTestId(view.baseElement, 'trade-roster-status'))
        .map(node => React.Children.toArray(node.textContent).join(''))
    expect(status()).toEqual(['Invalid roster', '• 1 over roster limit (2/1)'])
    await act(async () => view.rerender(React.createElement(TradeLegalityScreen, { ...props, teams: [{ ...own, legal: true, error: null }, other] })))
    expect(status()).toEqual(['Valid roster'])
    await act(async () => view.unmount())
})

// Keep keyboard scrollIntoView from being snapped back by content resize while preserving one-shot return restore.
it('restores a saved scroll position once without overriding later keyboard or content-resize scroll', async () => {
    const observers: { callback: ResizeObserverCallback; targets: Element[] }[] = []
    globalThis.ResizeObserver = class MockResizeObserver {
        private record: { callback: ResizeObserverCallback; targets: Element[] }
        constructor(callback: ResizeObserverCallback) {
            this.record = { callback, targets: [] }
            observers.push(this.record)
        }
        observe(target: Element) { this.record.targets.push(target) }
        unobserve() {}
        disconnect() { this.record.targets = [] }
    } as unknown as typeof ResizeObserver
    const triggerResize = (target: Element) => {
        for (const entry of observers) {
            if (entry.targets.includes(target)) {
                entry.callback([{ target } as ResizeObserverEntry], {} as ResizeObserver)
            }
        }
    }

    const own: TradeRosterPreview = { memberId: 'member-a', teamName: 'My team', limits: { active: 2, ir: 0, taxi: 0 },
        roster: [{ playerId: 'a', name: 'a', location: 'active' }], drops: [], moves: [], legal: true, error: null, reasons: [] }
    const baseProps = {
        trade: trade(), memberId: 'member-a', teams: [own], mode: 'propose' as const, loading: false, saving: false,
        error: null, onRetry: vi.fn(), onClose: vi.fn(), onSubmit: vi.fn(),
        editor: { incoming: [], roster: [], value: { taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: [] }, onChange: vi.fn() },
    }

    // Fresh review: keyboard scroll during a legality check keeps scrollPosition current during the check and survives settlement + content resize.
    const freshTop = { current: 0 }
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(TradeLegalityScreen, { ...baseProps, scrollPosition: freshTop })) })
    const root = findByTestId(view.baseElement, 'trade-legality-screen')
    const scroller = root.lastElementChild as HTMLElement
    const content = scroller.firstElementChild as HTMLElement
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 800 })
    Object.defineProperty(content, 'offsetHeight', { configurable: true, value: 2200 })

    await act(async () => view.rerender(React.createElement(TradeLegalityScreen, { ...baseProps, scrollPosition: undefined, loading: true })))
    scroller.scrollTop = 1400
    await act(async () => { fireEvent.scroll(scroller) })
    expect(freshTop.current).toBe(1400)
    await act(async () => view.rerender(React.createElement(TradeLegalityScreen, { ...baseProps, scrollPosition: freshTop, loading: false })))
    await act(async () => { triggerResize(content) })
    expect(scroller.scrollTop).toBe(1400)
    expect(freshTop.current).toBe(1400)
    await act(async () => view.unmount())

    // Returning review: grows in steps without clobbering savedTop on short initial height, restores once when tall enough, then stays at later keyboard scroll.
    observers.length = 0
    const savedTop = { current: 600 }
    await act(async () => { view = render(React.createElement(TradeLegalityScreen, { ...baseProps, scrollPosition: undefined })) })
    const root2 = findByTestId(view.baseElement, 'trade-legality-screen')
    const scroller2 = root2.lastElementChild as HTMLElement
    const content2 = scroller2.firstElementChild as HTMLElement
    Object.defineProperty(scroller2, 'clientHeight', { configurable: true, value: 800 })
    Object.defineProperty(content2, 'offsetHeight', { configurable: true, value: 500 })
    await act(async () => {
        triggerResize(scroller2)
        triggerResize(content2)
    })
    await act(async () => view.rerender(React.createElement(TradeLegalityScreen, { ...baseProps, scrollPosition: savedTop })))
    scroller2.scrollTop = 0
    await act(async () => { fireEvent.scroll(scroller2) })
    expect(savedTop.current).toBe(600)

    Object.defineProperty(content2, 'offsetHeight', { configurable: true, value: 2200 })
    await act(async () => { triggerResize(content2) })
    expect(scroller2.scrollTop).toBe(600)

    await act(async () => { fireEvent.keyDown(root2, { key: ' ' }) })
    scroller2.scrollTop = 1500
    await act(async () => { triggerResize(content2) })
    expect(scroller2.scrollTop).toBe(1500)
    await act(async () => view.unmount())
})
