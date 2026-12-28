// @vitest-environment happy-dom
import '../../helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findAllByLabel, press, textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, expect, it, vi } from 'vitest'
import { TradeNeedsCard } from '@/components/trades/TradeNeedsCard'

vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })

let screen: RenderResult | null = null

afterEach(async () => {
    if (screen) await act(async () => { screen?.unmount() })
    screen = null
})

const texts = () => textHosts(screen!.baseElement)
    .map(node => React.Children.toArray(node.textContent).join(''))
const button = () => findAllMocks(screen!.baseElement, 'Button')[0]

async function renderCard(overrides: Partial<React.ComponentProps<typeof TradeNeedsCard>> = {}) {
    await act(async () => {
        screen = render(React.createElement(TradeNeedsCard, {
            incoming: 0, awaitingVote: 0, outgoing: 0, proposeDisabled: false, onPropose: vi.fn(),
            ...overrides,
        }))
    })
}

it('counts every trade that needs the manager now', async () => {
    await renderCard({ incoming: 2, awaitingVote: 1 })
    expect(texts()).toContain('3')
    expect(texts()).toContain('offers to answer')
    expect(texts()).toContain('trade awaiting your vote')
    expect(texts()).not.toContain('pending offers')
    expect(findAllByLabel(screen!.baseElement, '2 offers to answer')).toHaveLength(1)
})

it('offers one large propose action when nothing needs the manager', async () => {
    const onPropose = vi.fn()
    await renderCard({ onPropose })
    expect(texts()).toContain('All caught up')
    expect(texts()).toContain('All clear')
    const actions = findAllMocks(screen!.baseElement, 'Button')
    expect(actions).toHaveLength(1)
    expect(button().props.title).toBe('Propose trade')
    expect(button().props.size).toBe('lg')
    expect(button().props.fullWidth).toBe(true)
    expect(button().props.disabled).toBe(false)
    await act(async () => { await press(button()) })
    expect(onPropose).toHaveBeenCalledTimes(1)
})

it('disables the propose action when trading is closed', async () => {
    await renderCard({ proposeDisabled: true })
    expect(button().props.disabled).toBe(true)
})

it('keeps the one-tap propose action under the needs rows', async () => {
    const onPropose = vi.fn()
    await renderCard({ incoming: 1, outgoing: 2, proposeLabel: 'Locked', onPropose })
    const actions = findAllMocks(screen!.baseElement, 'Button')
    expect(actions).toHaveLength(1)
    expect(button().props.title).toBe('Locked')
    expect(button().props.fullWidth).toBe(true)
    expect(button().props['aria-label']).toBe('Propose trade')
    await act(async () => { await press(button()) })
    expect(onPropose).toHaveBeenCalledTimes(1)
})
