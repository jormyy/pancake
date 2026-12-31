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
const empty = { incoming: 0, vetoes: 0, fixes: 0, waiting: 0, review: 0, validUntil: null }
const button = () => findAllMocks(screen!.baseElement, 'Button')[0]

async function renderCard(overrides: Partial<React.ComponentProps<typeof TradeNeedsCard>> = {}) {
    await act(async () => {
        screen = render(React.createElement(TradeNeedsCard, {
            counts: empty, proposeDisabled: false, onPropose: vi.fn(),
            ...overrides,
        }))
    })
}

// The Offers decision summary counts trades, not optional actions or individual roster problems.
it('counts replies, eligible vetoes and personal fixes without waiting or review', async () => {
    await renderCard({ counts: { ...empty, incoming: 2, vetoes: 1, fixes: 1, waiting: 8, review: 5 } })
    expect(texts()).toContain('4')
    expect(texts()).toContain('offers to answer')
    expect(texts()).toContain('veto available')
    expect(texts()).toContain('roster fix')
    expect(texts()).not.toContain('pending offers')
    expect(findAllByLabel(screen!.baseElement, '2 offers to answer')).toHaveLength(1)
})

it('offers one large propose action when nothing needs the manager', async () => {
    const onPropose = vi.fn()
    await renderCard({ onPropose })
    expect(texts()).toContain('No open offers')
    expect(texts()).not.toContain('All clear')
    const actions = findAllMocks(screen!.baseElement, 'Button')
    expect(actions).toHaveLength(1)
    expect(button().props.title).toBe('Propose trade')
    expect(button().props.size).toBe('lg')
    expect(button().props.fullWidth).toBe(true)
    expect(button().props.disabled).toBe(false)
    await act(async () => { await press(button()) })
    expect(onPropose).toHaveBeenCalledTimes(1)
})

it('disables the propose action when trading is closed even with replies due', async () => {
    await renderCard({ counts: { ...empty, incoming: 1 }, proposeDisabled: true })
    expect(texts()).toContain('offer to answer')
    expect(button().props.disabled).toBe(true)
})

it('keeps the one-tap propose action above waiting rows at zero decisions', async () => {
    const onPropose = vi.fn()
    await renderCard({ counts: { ...empty, waiting: 2 }, proposeLabel: 'Locked', onPropose })
    const actions = findAllMocks(screen!.baseElement, 'Button')
    expect(actions).toHaveLength(1)
    expect(texts()).toContain('All clear')
    expect(texts()).not.toContain('All caught up')
    expect(button().props.title).toBe('Locked')
    expect(button().props.fullWidth).toBe(true)
    expect(button().props['aria-label']).toBe('Propose trade')
    await act(async () => { await press(button()) })
    expect(onPropose).toHaveBeenCalledTimes(1)
})

it('labels a saved snapshot instead of claiming current decisions', async () => {
    await renderCard({ counts: { ...empty, incoming: 1 }, saved: true })
    expect(texts()).toContain('Saved decisions')
    expect(texts()).not.toContain('Needs you now')
})

it('never claims all clear for a legacy payload with no totals', async () => {
    await renderCard({ counts: undefined })
    expect(texts()).not.toContain('All clear')
    expect(texts()).not.toContain('No open offers')
})
