// @vitest-environment happy-dom
import React from 'react'
import { act, render as mount, fireEvent, type RenderResult } from '@testing-library/react'
import { findByTestId, textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PendingTradeRosterPlan } from '@/components/trades/PendingTradeRosterPlan'
import { trade } from '../../helpers/fixtures'
import type { TradeRosterPreview } from '@/lib/trades'

const reads = vi.hoisted(() => ({ roster: vi.fn(), preview: vi.fn(), accept: vi.fn(), save: vi.fn(), focused: true, league: { id: 'league', status: 'active', ir_slots: 2, taxi_slots: 3, trade_deadline: null as string | null } }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => reads.focused, useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/roster', () => ({ getRoster: reads.roster }))
vi.mock('@/lib/trade-legality', () => ({ previewTradeLegality: reads.preview }))
vi.mock('@/lib/trades', async importOriginal => ({ ...await importOriginal<object>(), acceptTrade: reads.accept, setTradeRosterPlan: reads.save }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ currentLeague: reads.league }) }))
vi.mock('@/components/ui/ModalLayer', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return { ModalLayer: mockHost('ModalLayer') } })
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button'), ErrorBanner: mockHost('ErrorBanner'), PageHeader: ({ actions }: { actions: React.ReactNode }) => React.createElement('div', null, actions) }) })
vi.mock('@/components/trades/TradeCard', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ TradeCard: mockHost('TradeCard') }) })
vi.mock('@/components/trades/TradeRosterPlanEditor', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ TradeRosterPlanEditor: mockHost('TradeRosterPlanEditor') }) })
let screen: RenderResult
const told = vi.fn()
const teams: TradeRosterPreview[] = [{ memberId: 'member', teamName: 'Matthew', limits: { active: 20, ir: 2, taxi: 3 }, roster: [], drops: [], moves: [], error: null }]
const text = () => textHosts(screen.baseElement).map(node => React.Children.toArray(node.textContent).join(''))
const confirmDisabled = () => (findByTestId(screen.baseElement, 'trade-confirm-accept') as HTMLButtonElement).disabled
const render = (value = trade(), onConfirmed = vi.fn(), onCancel = vi.fn()) => React.createElement(PendingTradeRosterPlan, { trade: value, memberId: 'member', onCancel, onConfirmed })
const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(150) }) }
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('alert', told.mockReset()); reads.league.id = 'league'; reads.league.trade_deadline = null; reads.accept.mockReset(); reads.save.mockReset(); reads.focused = true; reads.roster.mockReset().mockResolvedValue([]); reads.preview.mockReset().mockResolvedValue(teams) })
afterEach(async () => { await act(async () => screen?.unmount()); vi.useRealTimers(); vi.unstubAllGlobals() })

it('blocks acceptance during replacement reads and a failed refresh', async () => {
    const offer = trade()
    await act(async () => { screen = mount(render(offer)) })
    await settle()
    expect(text()).toContain('Valid roster')
    let resolve!: (value: TradeRosterPreview[]) => void
    reads.preview.mockReturnValueOnce(new Promise<TradeRosterPreview[]>(done => { resolve = done }))
    await act(async () => screen.rerender(render({ ...offer, version: 2 })))
    await settle()
    expect(text()).toContain('Checking roster…')
    expect(confirmDisabled()).toBe(true)
    await act(async () => resolve(teams))
    expect(confirmDisabled()).toBe(false)
    reads.preview.mockRejectedValueOnce(new Error('temporarily unavailable'))
    await act(async () => screen.rerender(render({ ...offer, version: 3 })))
    await settle()
    expect(findMock(screen.baseElement, 'ErrorBanner').props.message).toBe('temporarily unavailable')
    expect(text()).not.toContain('Checking roster…')
    expect(confirmDisabled()).toBe(true)
})

it('keeps a legal plan valid while refreshing the same terms', async () => {
    const offer = trade()
    await act(async () => { screen = mount(render(offer)) })
    await settle()
    expect(confirmDisabled()).toBe(false)
    reads.preview.mockReturnValueOnce(new Promise(() => {}))
    await act(async () => screen.rerender(render({ ...offer, notes: 'Background update' })))
    await settle()
    expect(confirmDisabled()).toBe(false)
    expect(text()).toContain('Valid roster')
})

it('blocks changed terms and rejects a previous offer response', async () => {
    const offer = trade()
    let resolve!: (value: TradeRosterPreview[]) => void
    reads.preview.mockReturnValueOnce(new Promise<TradeRosterPreview[]>(done => { resolve = done })).mockResolvedValueOnce(teams)
    await act(async () => { screen = mount(render(offer)) })
    await settle()
    await act(async () => screen.rerender(render({ ...offer, id: 'next' })))
    await settle()
    const settled = text()
    await act(async () => resolve([]))
    expect(text()).toEqual(settled)
    expect(confirmDisabled()).toBe(false)
    reads.preview.mockReturnValueOnce(new Promise(() => {}))
    await act(async () => screen.rerender(render({ ...offer, id: 'next', version: 2 })))
    await settle()
    expect(text()).toContain('Checking roster…')
    expect(confirmDisabled()).toBe(true)
})

it('hides review while stats has focus and restores the chosen plan', async () => {
    const offer = trade()
    await act(async () => { screen = mount(render(offer)) })
    await settle()
    const plan = { taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: ['player'] }
    await act(async () => findMock(screen.baseElement, 'TradeRosterPlanEditor').props.onChange(plan))
    reads.focused = false
    await act(async () => screen.rerender(render(offer)))
    expect(findMock(screen.baseElement, 'ModalLayer').props.visible).toBe(false)
    reads.focused = true
    await act(async () => screen.rerender(render(offer)))
    expect(findMock(screen.baseElement, 'ModalLayer').props.visible).toBe(true)
    expect(findMock(screen.baseElement, 'TradeRosterPlanEditor').props.value).toEqual(plan)
})

it('keeps the server refusal on screen when the same offer refreshes', async () => {
    const offer = trade()
    await act(async () => { screen = mount(render(offer)) })
    await settle()
    const refusal = 'Trades are locked from the trade deadline until the champion is finalized.'
    reads.accept.mockRejectedValueOnce(new Error(refusal))
    await act(async () => fireEvent.click(findByTestId(screen.baseElement, 'trade-confirm-accept')))
    await settle()
    const banner = () => findAllMocks(screen.baseElement, 'ErrorBanner').map(node => node.props.message)
    expect(banner()).toEqual([refusal])
    await act(async () => screen.rerender(render({ ...offer, notes: 'Background update' })))
    await settle()
    expect(banner()).toEqual([refusal])
    expect(confirmDisabled()).toBe(true)
})

it('shows that the acceptance is being sent while the request is open', async () => {
    await act(async () => { screen = mount(render(trade())) })
    await settle()
    let finish!: () => void
    reads.accept.mockReturnValueOnce(new Promise<void>(done => { finish = done }))
    await act(async () => { void fireEvent.click(findByTestId(screen.baseElement, 'trade-confirm-accept')) })
    const submit = findByTestId(screen.baseElement, 'trade-confirm-accept')
    expect(submit.getAttribute('aria-busy')).toBe('true')
    expect(text()).toContain('Accepting…')
    await act(async () => finish())
    expect(findByTestId(screen.baseElement, 'trade-confirm-accept').getAttribute('aria-busy')).toBe('false')
})

it('locks only the final acceptance at Eastern midnight and leaves a partial response available', async () => {
    vi.setSystemTime(new Date('2027-02-11T20:59:59-08:00'))
    reads.league.trade_deadline = '2027-02-11'
    const offer = trade({ status: 'pending', recipientMemberId: 'member' })
    await act(async () => { screen = mount(render(offer)) })
    await settle()
    expect(confirmDisabled()).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(850) })
    expect(confirmDisabled()).toBe(true)
    expect(text()).toContain('Trading is closed in this league.')
    await act(async () => fireEvent.click(findByTestId(screen.baseElement, 'trade-confirm-accept')))
    expect(reads.accept).not.toHaveBeenCalled()

    const participants = ['member-a', 'member', 'member-c'].map((memberId, sortOrder) => ({
        memberId, teamName: memberId, sortOrder, isInitiator: sortOrder === 0, acceptedAt: sortOrder === 0 ? offer.proposedAt : null,
    }))
    const multi = { ...offer, isMultiTeam: true, participants }
    await act(async () => screen.rerender(render(multi)))
    await settle()
    expect(confirmDisabled()).toBe(false)
    await act(async () => fireEvent.click(findByTestId(screen.baseElement, 'trade-confirm-accept')))
    expect(reads.accept).toHaveBeenCalledOnce()
    await act(async () => screen.rerender(render({ ...multi, participants: participants.map(row =>
        row.memberId === 'member-c' ? { ...row, acceptedAt: offer.proposedAt } : row) })))
    await settle()
    expect(confirmDisabled()).toBe(true)
    await act(async () => screen.rerender(render({ ...offer, status: 'accepted' })))
    await settle()
    expect(confirmDisabled()).toBe(false)
})

it.each(['pending', 'accepted'] as const)('after closing review, ignores a late %s confirmation and says a late refusal', async status => {
    const offer = trade({ status })
    const onConfirmed = vi.fn()
    let finish!: () => void
    const write = status === 'accepted' ? reads.save : reads.accept
    write.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
    await act(async () => { screen = mount(render(offer, onConfirmed)) })
    await settle()
    await act(async () => { void fireEvent.click(findByTestId(screen.baseElement, 'trade-confirm-accept')) })
    await act(async () => screen.unmount())
    await act(async () => finish())
    expect(onConfirmed).not.toHaveBeenCalled()

    let fail!: (error: Error) => void
    write.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { fail = reject }))
    await act(async () => { screen = mount(render(offer, onConfirmed)) })
    await settle()
    reads.preview.mockClear()
    await act(async () => { void fireEvent.click(findByTestId(screen.baseElement, 'trade-confirm-accept')) })
    await act(async () => screen.unmount())
    expect(told).not.toHaveBeenCalled()
    await act(async () => fail(new Error('Stale refusal')))
    expect(told).toHaveBeenCalledExactlyOnceWith(`Could not ${status === 'accepted' ? 'save your roster plan' : 'accept the trade'}\n\nStale refusal`)
    expect(onConfirmed).not.toHaveBeenCalled()
    expect(reads.preview).not.toHaveBeenCalled()
})

it('keeps a late reply off the screen after switching offers or leaving focus, and keeps confirmation when the same offer refreshes', async () => {
    const first = trade({ id: 'offer-1' })
    const second = trade({ id: 'offer-2' })
    const onConfirmed = vi.fn()
    let failFirst!: (error: Error) => void
    reads.accept.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { failFirst = reject }))
    await act(async () => { screen = mount(render(first, onConfirmed)) })
    await settle()
    await act(async () => { void fireEvent.click(findByTestId(screen.baseElement, 'trade-confirm-accept')) })
    await act(async () => screen.rerender(render(second, onConfirmed)))
    await settle()
    const previewsAfterSwitch = reads.preview.mock.calls.length
    await act(async () => failFirst(new Error('First offer failed')))
    expect(told).toHaveBeenCalledExactlyOnceWith('Could not accept the trade\n\nFirst offer failed')
    expect(findAllMocks(screen.baseElement, 'ErrorBanner')).toHaveLength(0)
    expect(reads.preview.mock.calls.length).toBe(previewsAfterSwitch)
    expect(confirmDisabled()).toBe(false)

    // Leaving focus and returning invalidates an in-flight reply.
    let finishHidden!: () => void
    reads.accept.mockReturnValueOnce(new Promise<void>(resolve => { finishHidden = resolve }))
    await act(async () => { void fireEvent.click(findByTestId(screen.baseElement, 'trade-confirm-accept')) })
    reads.focused = false
    await act(async () => screen.rerender(render(second, onConfirmed)))
    reads.focused = true
    await act(async () => screen.rerender(render(second, onConfirmed)))
    await act(async () => finishHidden())
    expect(onConfirmed).not.toHaveBeenCalled()

    // Refreshing the same offer during an in-flight accept preserves the valid confirmation.
    const refreshedConfirmed = vi.fn()
    let finishSame!: () => void
    reads.accept.mockReturnValueOnce(new Promise<void>(resolve => { finishSame = resolve }))
    await act(async () => { void fireEvent.click(findByTestId(screen.baseElement, 'trade-confirm-accept')) })
    await act(async () => screen.rerender(render({ ...second, notes: 'Live refresh', version: 2 }, refreshedConfirmed)))
    await act(async () => finishSame())
    expect(refreshedConfirmed).toHaveBeenCalledOnce()
    expect(onConfirmed).not.toHaveBeenCalled()
})

it('does not let a closed TradeOfferRow review reply reopen the old offer or close a reopened review', async () => {
    const { TradeOfferRow } = await import('@/components/trades/TradeListRow')
    const offer = trade({ id: 'offer-row-1', status: 'pending', completedAt: null })
    const onAccept = vi.fn()
    let finishFirst!: () => void
    reads.accept.mockReturnValueOnce(new Promise<void>(resolve => { finishFirst = resolve }))
    const row = (value = offer) => React.createElement(TradeOfferRow, {
        item: { _type: 'trade', trade: value }, myMemberId: 'member', tab: 'offers',
        tradeVetoMode: 'member_vote', isCommissioner: false, acting: false, decisionsDisabled: false,
        onAccept, onReject: vi.fn(), onVeto: vi.fn(), onWithdraw: vi.fn(), onAnalyze: vi.fn(),
    })
    await act(async () => { screen = mount(row()) })
    await act(async () => { findMock(screen.baseElement, 'TradeCard').props.onAccept() })
    await settle()
    await act(async () => { void fireEvent.click(findByTestId(screen.baseElement, 'trade-confirm-accept')) })
    // User closes review, then opens a fresh review visit before the first reply resolves.
    await act(async () => { findMock(screen.baseElement, 'ModalLayer').props.onRequestClose() })
    await act(async () => { findMock(screen.baseElement, 'TradeCard').props.onAccept() })
    await settle()
    await act(async () => finishFirst())
    expect(onAccept).not.toHaveBeenCalled()
    expect(findAllMocks(screen.baseElement, 'ModalLayer')).toHaveLength(1)
})
