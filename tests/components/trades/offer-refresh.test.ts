import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PendingTradeRosterPlan } from '@/components/trades/PendingTradeRosterPlan'
import { trade } from '../../helpers/fixtures'
import type { TradeRosterPreview } from '@/lib/trades'
import { findByTestId, textHosts } from '../../helpers/host-tree'

const reads = vi.hoisted(() => ({ roster: vi.fn(), preview: vi.fn(), accept: vi.fn(), focused: true }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => reads.focused }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/roster', () => ({ getRoster: reads.roster }))
vi.mock('@/lib/trade-legality', () => ({ previewTradeLegality: reads.preview }))
vi.mock('@/lib/trades', async importOriginal => ({ ...await importOriginal<object>(), acceptTrade: reads.accept }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ currentLeague: { id: 'league', ir_slots: 2, taxi_slots: 3 } }) }))
vi.mock('react-native', () => ({ Text: 'Text', Pressable: 'Pressable', View: 'View', Modal: 'Modal', ScrollView: 'ScrollView', Platform: { OS: 'web' }, StyleSheet: { create: (value: unknown) => value } }))
vi.mock('@/components/ui/ModalLayer', () => ({ ModalLayer: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('Modal', props, children) }))
vi.mock('@/components/ui', () => ({ Button: 'Button', ErrorBanner: 'ErrorBanner', PageHeader: ({ actions }: { actions: React.ReactNode }) => React.createElement('View', null, actions) }))
vi.mock('@/components/trades/TradeCard', () => ({ TradeCard: 'TradeCard' }))
vi.mock('@/components/trades/TradeRosterPlanEditor', () => ({ TradeRosterPlanEditor: 'TradeRosterPlanEditor' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let screen: ReactTestRenderer
const teams: TradeRosterPreview[] = [{ memberId: 'member', teamName: 'Matthew', limits: { active: 20, ir: 2, taxi: 3 }, roster: [], drops: [], moves: [], error: null }]
const text = () => textHosts(screen.root).map(node => React.Children.toArray(node.props.children).join(''))
const confirmDisabled = () => findByTestId(screen.root, 'trade-confirm-accept').props.disabled
const render = (value = trade()) => React.createElement(PendingTradeRosterPlan, { trade: value, memberId: 'member', onCancel: vi.fn(), onConfirmed: vi.fn() })
const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(150) }) }
beforeEach(() => { vi.useFakeTimers(); reads.focused = true; reads.roster.mockReset().mockResolvedValue([]); reads.preview.mockReset().mockResolvedValue(teams) })
afterEach(async () => { await act(async () => screen?.unmount()); vi.useRealTimers() })

it('blocks acceptance during replacement reads and a failed refresh', async () => {
    const offer = trade()
    await act(async () => { screen = create(render(offer)) })
    await settle()
    expect(text()).toContain('Valid roster')
    let resolve!: (value: TradeRosterPreview[]) => void
    reads.preview.mockReturnValueOnce(new Promise<TradeRosterPreview[]>(done => { resolve = done }))
    await act(async () => screen.update(render({ ...offer, version: 2 })))
    await settle()
    expect(text()).toContain('Checking roster…')
    expect(confirmDisabled()).toBe(true)
    await act(async () => resolve(teams))
    expect(confirmDisabled()).toBe(false)
    reads.preview.mockRejectedValueOnce(new Error('temporarily unavailable'))
    await act(async () => screen.update(render({ ...offer, version: 3 })))
    await settle()
    expect(text()).toContain('Checking roster…')
    expect(confirmDisabled()).toBe(true)
})

it('keeps a legal plan valid while refreshing the same terms', async () => {
    const offer = trade()
    await act(async () => { screen = create(render(offer)) })
    await settle()
    expect(confirmDisabled()).toBe(false)
    reads.preview.mockReturnValueOnce(new Promise(() => {}))
    await act(async () => screen.update(render({ ...offer, notes: 'Background update' })))
    await settle()
    expect(confirmDisabled()).toBe(false)
    expect(text()).toContain('Valid roster')
})

it('blocks changed terms and rejects a previous offer response', async () => {
    const offer = trade()
    let resolve!: (value: TradeRosterPreview[]) => void
    reads.preview.mockReturnValueOnce(new Promise<TradeRosterPreview[]>(done => { resolve = done })).mockResolvedValueOnce(teams)
    await act(async () => { screen = create(render(offer)) })
    await settle()
    await act(async () => screen.update(render({ ...offer, id: 'next' })))
    await settle()
    const settled = text()
    await act(async () => resolve([]))
    expect(text()).toEqual(settled)
    expect(confirmDisabled()).toBe(false)
    reads.preview.mockReturnValueOnce(new Promise(() => {}))
    await act(async () => screen.update(render({ ...offer, id: 'next', version: 2 })))
    await settle()
    expect(text()).toContain('Checking roster…')
    expect(confirmDisabled()).toBe(true)
})

it('hides review while stats has focus and restores the chosen plan', async () => {
    const offer = trade()
    await act(async () => { screen = create(render(offer)) })
    await settle()
    const plan = { taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: ['player'] }
    await act(async () => screen.root.findByType('TradeRosterPlanEditor' as React.ElementType).props.onChange(plan))
    reads.focused = false
    await act(async () => screen.update(render(offer)))
    expect(screen.root.findByType('Modal' as React.ElementType).props.visible).toBe(false)
    reads.focused = true
    await act(async () => screen.update(render(offer)))
    expect(screen.root.findByType('Modal' as React.ElementType).props.visible).toBe(true)
    expect(screen.root.findByType('TradeRosterPlanEditor' as React.ElementType).props.value).toEqual(plan)
})

it('keeps the server refusal on screen when the same offer refreshes', async () => {
    const offer = trade()
    await act(async () => { screen = create(render(offer)) })
    await settle()
    const refusal = 'Trades are locked from the trade deadline until the champion is finalized.'
    reads.accept.mockRejectedValueOnce(new Error(refusal))
    await act(async () => findByTestId(screen.root, 'trade-confirm-accept').props.onClick())
    await settle()
    const banner = () => screen.root.findAllByType('ErrorBanner' as React.ElementType).map(node => node.props.message)
    expect(banner()).toEqual([refusal])
    await act(async () => screen.update(render({ ...offer, notes: 'Background update' })))
    await settle()
    expect(banner()).toEqual([refusal])
    expect(confirmDisabled()).toBe(true)
})

it('shows that the acceptance is being sent while the request is open', async () => {
    await act(async () => { screen = create(render(trade())) })
    await settle()
    let finish!: () => void
    reads.accept.mockReturnValueOnce(new Promise<void>(done => { finish = done }))
    await act(async () => { void findByTestId(screen.root, 'trade-confirm-accept').props.onClick() })
    const submit = findByTestId(screen.root, 'trade-confirm-accept')
    expect(submit.props['aria-busy']).toBe(true)
    expect(text()).toContain('Accepting…')
    await act(async () => finish())
    expect(findByTestId(screen.root, 'trade-confirm-accept').props['aria-busy']).toBe(false)
})
