import '../../helpers/native-component-mocks'
import React from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { PicksBankList } from '@/components/league/LeaguePicksBank'
import { ItemSeparator } from '@/components/ItemSeparator'
import { SectionBand } from '@/components/ui/SectionBand'
import { storedDraftYear } from '@/lib/picks'
import { borderWidth } from '@/constants/tokens'

vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState' }))
vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusScrollView: 'ScrollView' }))
vi.mock('@/components/ui/SegmentedControl', () => ({ SegmentedControl: 'SegmentedControl' }))
vi.mock('@/components/ui/Page', () => ({ usePageMetrics: () => ({ padX: 16 }) }))
const viewport = vi.hoisted(() => ({ viewportWidth: 390, viewportHeight: 844, compactLandscape: false }))
vi.mock('@/hooks/use-web-viewport', () => ({ useWebViewport: () => viewport }))

let screen: ReactTestRenderer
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
const show = async (picks: ReturnType<typeof pick>[]) => { await act(async () => { screen = create(React.createElement(PicksBankList, { picks })) }) }
const rows = () => screen.root.findAll(node => node.props.role === 'listitem').map(row => String(row.props.accessibilityLabel))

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
const drawn = () => screen.root.findAll(node => node.type === ItemSeparator || node.type === SectionBand
    || node.props.role === 'listitem' || node.props.testID === 'pick-round-divider' || node.props.testID === 'pick-year-divider').map(node =>
    node.type === ItemSeparator ? 'line'
        : node.type === SectionBand ? `band ${node.props.label}`
            : node.props.testID === 'pick-round-divider' ? 'round rule'
                : node.props.testID === 'pick-year-divider' ? 'year gap'
                    : String(node.props.accessibilityLabel).split(' (')[0])
const height = (node: ReactTestInstance) => Number(node.props.style.height)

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
    expect(screen.root.findAllByType(ItemSeparator)[0].findByType('div' as React.ElementType).props.className).toContain('separator')
    const line = borderWidth.thin
    const roundRule = height(screen.root.findByProps({ testID: 'pick-round-divider' }))
    const yearGap = height(screen.root.findByProps({ testID: 'pick-year-divider' }))
    expect(roundRule).toBeGreaterThan(line)
    expect(yearGap).toBeGreaterThan(roundRule)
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
