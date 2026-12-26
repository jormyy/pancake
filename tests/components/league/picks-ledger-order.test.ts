// @vitest-environment happy-dom
import '../../helpers/native-component-mocks'
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { elements, testIdOf, labelOf, findByTestId } from '@/tests/helpers/dom-tree'
import { afterEach, expect, it, vi } from 'vitest'
import { PicksBankList } from '@/components/league/LeaguePicksBank'
import { ItemSeparator } from '@/components/ItemSeparator'
import { SectionBand } from '@/components/ui/SectionBand'
import { storedDraftYear } from '@/lib/picks'
import { borderWidth, spacing } from '@/constants/tokens'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/ItemSeparator', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/ItemSeparator')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, ItemSeparator: spyComponent('ItemSeparator', original.ItemSeparator) }
})

vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState') }) })
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusScrollView: 'div' }))
vi.mock('@/components/ui/SegmentedControl', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ SegmentedControl: mockHost('SegmentedControl') }) })
vi.mock('@/components/ui/Page', () => ({ usePageMetrics: () => ({ padX: 16 }) }))
const viewport = vi.hoisted(() => ({ viewportWidth: 390, viewportHeight: 844, compactLandscape: false }))
vi.mock('@/hooks/use-web-viewport', () => ({ useWebViewport: () => viewport }))

let screen: RenderResult
afterEach(async () => {
    await act(async () => screen?.unmount())
    viewport.viewportWidth = 390
})

type Slots = { projectedSlot?: number; draftSlot?: number }
const pick = (year: number, round: number, team: number, slots: Slots) => ({
    id: `${year}-${round}-${team}`, seasonYear: storedDraftYear(year), round, isUsed: false,
    originalOwnerMemberId: `member-${team}`, originalTeamName: `E2E Team ${team}`,
    currentOwnerMemberId: `member-${team}`, currentTeamName: `E2E Team ${team}`, ...slots,
})
// Three teams of a ten-team league with the slots a daily projection run saved for them: 3, 1 and 10 in 2027, then 10, 9 and 8 in 2028.
const projected = [
    pick(2027, 1, 1, { projectedSlot: 3 }), pick(2027, 1, 2, { projectedSlot: 1 }), pick(2027, 1, 3, { projectedSlot: 10 }),
    pick(2027, 2, 1, { projectedSlot: 3 }), pick(2027, 2, 2, { projectedSlot: 1 }),
    pick(2028, 1, 1, { projectedSlot: 10 }), pick(2028, 1, 2, { projectedSlot: 9 }), pick(2028, 1, 3, { projectedSlot: 8 }),
]
const show = async (picks: ReturnType<typeof pick>[]) => { await act(async () => { screen = render(React.createElement(PicksBankList, { picks })) }) }
const rows = () => elements(screen.baseElement).filter(node => node.getAttribute('role') === 'listitem').map(row => String(labelOf(row)))

// The ask: order the Picks screen by the projected slot.
it('orders each round of each year by projected slot', async () => {
    await show(projected)
    expect(rows()).toEqual([
        '2027 Round 1 (projected pick 1 of round 1), from E2E Team 2, owner E2E Team 2, original pick',
        '2027 Round 1 (projected pick 3 of round 1), from E2E Team 1, owner E2E Team 1, original pick',
        '2027 Round 1 (projected pick 10 of round 1), from E2E Team 3, owner E2E Team 3, original pick',
        '2027 Round 2 (projected pick 1 of round 2), from E2E Team 2, owner E2E Team 2, original pick',
        '2027 Round 2 (projected pick 3 of round 2), from E2E Team 1, owner E2E Team 1, original pick',
        '2028 Round 1 (projected pick 8 of round 1), from E2E Team 3, owner E2E Team 3, original pick',
        '2028 Round 1 (projected pick 9 of round 1), from E2E Team 2, owner E2E Team 2, original pick',
        '2028 Round 1 (projected pick 10 of round 1), from E2E Team 1, owner E2E Team 1, original pick',
    ])
})

// The ask orders picks by the slot each one shows: the draft order's slot replaces the projection once it is set,
// and a pick the daily run has not reached yet shows none.
it('orders a round by its draft order once set, and keeps a pick with no slot after the slotted ones', async () => {
    await show([
        pick(2027, 1, 1, { projectedSlot: 3, draftSlot: 2 }), pick(2027, 1, 2, { projectedSlot: 1, draftSlot: 3 }), pick(2027, 1, 3, { projectedSlot: 10, draftSlot: 1 }),
        pick(2029, 1, 1, {}), pick(2029, 1, 2, {}), pick(2029, 1, 3, { projectedSlot: 8 }),
    ])
    expect(rows()).toEqual([
        '2027 Round 1 (pick 1 of round 1), from E2E Team 3, owner E2E Team 3, original pick',
        '2027 Round 1 (pick 2 of round 1), from E2E Team 1, owner E2E Team 1, original pick',
        '2027 Round 1 (pick 3 of round 1), from E2E Team 2, owner E2E Team 2, original pick',
        '2029 Round 1 (projected pick 8 of round 1), from E2E Team 3, owner E2E Team 3, original pick',
        '2029 Round 1, from E2E Team 1, owner E2E Team 1, original pick',
        '2029 Round 1, from E2E Team 2, owner E2E Team 2, original pick',
    ])
})

// Everything the list draws, top to bottom: each row by its year and round, and what is drawn between rows.
const drawn = () => elements(screen.baseElement).filter(node => node.type === ItemSeparator || node.type === SectionBand
    || node.getAttribute('role') === 'listitem' || testIdOf(node) === 'pick-round-divider' || testIdOf(node) === 'pick-year-divider').map(node =>
    node.type === ItemSeparator ? 'line'
        : node.type === SectionBand ? `band ${node.props.label}`
            : testIdOf(node) === 'pick-round-divider' ? 'round rule'
                : testIdOf(node) === 'pick-year-divider' ? 'year gap'
                    : String(labelOf(node)).split(' (')[0])

// The ask: borders between years, and between rounds within a year.
it('separates years with a gap and rounds with a rule on a phone, each heavier than the line between rows', async () => {
    await show(projected)
    expect(drawn()).toEqual([
        '2027 Round 1', 'line', '2027 Round 1', 'line', '2027 Round 1',
        'round rule',
        '2027 Round 2', 'line', '2027 Round 2',
        'year gap',
        '2028 Round 1', 'line', '2028 Round 1', 'line', '2028 Round 1',
    ])
    expect(instancesOf('ItemSeparator')[0].querySelector<HTMLElement>('div')!.className).toContain('separator')
    // The roundDivider class is a strong border tall and the yearDivider class a large space tall (tools/parity/cases/LeagueTables.tsx draws both).
    expect(findByTestId(screen.baseElement, 'pick-round-divider').className).toContain('roundDivider')
    expect(findByTestId(screen.baseElement, 'pick-year-divider').className).toContain('yearDivider')
    expect(borderWidth.strong).toBeGreaterThan(borderWidth.thin)
    expect(spacing.lg).toBeGreaterThan(borderWidth.strong)
})

// The ask's borders in the wide table, where a band already names each year and so is its border.
it('rules off rounds under each year band in the wide table', async () => {
    viewport.viewportWidth = 1024
    await show(projected)
    expect(drawn()).toEqual([
        'band 2027', 'line', '2027 Round 1', 'line', '2027 Round 1', 'line', '2027 Round 1',
        'round rule',
        '2027 Round 2', 'line', '2027 Round 2',
        'line', 'band 2028', 'line',
        '2028 Round 1', 'line', '2028 Round 1', 'line', '2028 Round 1',
    ])
})
