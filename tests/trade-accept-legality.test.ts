// @vitest-environment happy-dom
import './helpers/native-component-mocks'
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { a11yState, findByLabel, findByTestId, press, buttonsNamed } from '@/tests/helpers/dom-tree'
import { expect, it, vi } from 'vitest'
import { TradeDetailsPanel } from '@/components/trades/TradeDetailsPanel'
import { trade, rosterPlayer } from './helpers/fixtures'
import type { TradeRosterPreview } from '@/lib/trades'

const mocks = vi.hoisted(() => ({ read: vi.fn(), roster: vi.fn(), accept: vi.fn(), save: vi.fn(), withdraw: vi.fn(), confirm: vi.fn(), success: vi.fn(), alert: vi.fn() }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button'), ErrorBanner: mockHost('ErrorBanner'), PageHeader: ({ title, actions }: { title: string; actions: React.ReactNode }) => React.createElement('div', null, title, actions) }) })
vi.mock('@/lib/roster', () => ({ getRoster: mocks.roster }))
vi.mock('@/lib/trade-legality', () => ({ previewTradeLegality: mocks.read }))
vi.mock('@/lib/trades', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/trades')>(), acceptTrade: mocks.accept, setTradeRosterPlan: mocks.save, withdrawTrade: mocks.withdraw }))
vi.mock('@/lib/alert', () => ({ confirmAction: mocks.confirm, showSuccess: mocks.success, showAlert: mocks.alert }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ currentLeague: { id: 'league', status: 'active', roster_size: 20, ir_slots: 2, taxi_slots: 3 } }) }))
vi.mock('@/components/trades/SavedTradeEstimate', () => ({ SavedTradeEstimate: () => null }))

it.each(['member-a', 'member-b'])('allows only the proposer to cancel during review: %s', async memberId => {
    mocks.withdraw.mockClear()
    mocks.withdraw.mockResolvedValue(undefined)
    mocks.confirm.mockImplementation((_title, _message, confirm) => confirm())
    const offer = trade({ status: 'accepted', vetoWindowExpiresAt: new Date(Date.now() + 3600000).toISOString() })
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(TradeDetailsPanel, {
        context: { trade: offer, myMemberId: memberId, tab: 'history' },
        actions: { acting: true, onAccept: vi.fn(), onReject: vi.fn(), onVeto: vi.fn(), onWithdraw: vi.fn() }, onAnalyze: vi.fn(),
    })) })
    const buttons = buttonsNamed(view.baseElement, 'Cancel trade')
    expect(buttons).toHaveLength(memberId === 'member-a' ? 1 : 0)
    if (buttons.length) {
        expect((buttons[0] as HTMLButtonElement).disabled).toBe(false)
        await act(async () => await press(buttons[0]))
        expect(mocks.withdraw).toHaveBeenCalledWith(offer.id, memberId)
        expect(mocks.success).toHaveBeenCalledExactlyOnceWith('Trade cancelled', 'Saved roster choices did not run.')
        expect(buttonsNamed(view.baseElement, 'Cancel trade')).toHaveLength(0)
    }
    await act(async () => view.unmount())
})

it('shows the SQL cancellation error and retains the trade', async () => {
    mocks.withdraw.mockRejectedValue(new Error('The review window has ended.'))
    mocks.confirm.mockImplementation((_title, _message, confirm) => confirm())
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(TradeDetailsPanel, {
        context: { trade: trade({ status: 'accepted', vetoWindowExpiresAt: new Date(Date.now() + 3600000).toISOString() }), myMemberId: 'member-a', tab: 'history' },
        actions: { acting: false, onAccept: vi.fn(), onReject: vi.fn(), onVeto: vi.fn(), onWithdraw: vi.fn() }, onAnalyze: vi.fn(),
    })) })
    await act(async () => fireEvent.click(buttonsNamed(view.baseElement, 'Cancel trade')[0]))
    expect(view.baseElement.textContent).toContain('The review window has ended.')
    expect((buttonsNamed(view.baseElement, 'Cancel trade')[0] as HTMLButtonElement).disabled).toBe(false)
    await act(async () => view.unmount())
})

it('opens a roster preview and saves the repaired plan with acceptance', async () => {
    const errors = vi.spyOn(console, 'error')
    const preview: TradeRosterPreview = {
        memberId: 'member-b', teamName: 'Team B', limits: { active: 0, ir: 2, taxi: 3 },
        roster: [{ playerId: 'player-a', name: 'Player A', location: 'active' }], drops: [], moves: [], legal: false, error: 'overflow',
        reasons: [{ memberId: 'member-b', teamName: 'Team B', rule: 'active_slots', message: 'Team B must drop 1 player.', suggestedMoves: [] }],
    }
    mocks.roster.mockResolvedValue([rosterPlayer()])
    mocks.read.mockResolvedValue([preview])
    mocks.accept.mockResolvedValue(undefined)
    const onRosterPlan = vi.fn()
    const offer = trade({ status: 'pending', completedAt: null, version: 4 })
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(TradeDetailsPanel, {
        context: { trade: offer, myMemberId: 'member-b', tab: 'offers' },
        actions: { acting: false, onAccept: vi.fn(), onRosterPlan, onReject: vi.fn(), onVeto: vi.fn(), onWithdraw: vi.fn() }, onAnalyze: vi.fn(),
    })) })
    await act(async () => await press(findByLabel(view.baseElement, 'Accept trade with Team A')))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
    const duplicateKeys = errors.mock.calls.some(call => call.map(String).join(' ').includes('same key'))
    errors.mockRestore()
    expect(duplicateKeys).toBe(false)
    expect(view.baseElement.textContent).toContain('Invalid roster')
    expect(view.baseElement.textContent).toContain('1 over roster limit (1/0)')
    const confirm = () => findByTestId(view.baseElement, 'trade-confirm-accept')
    expect((confirm() as HTMLButtonElement).disabled).toBe(true)
    mocks.read.mockResolvedValue([{ ...preview, roster: [], error: null, reasons: [], legal: true }])
    await act(async () => await press(findByLabel(view.baseElement, 'Drop Player A at completion')))
    expect(onRosterPlan).not.toHaveBeenCalled()
    expect(mocks.accept).not.toHaveBeenCalled()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
    expect((confirm() as HTMLButtonElement).disabled).toBe(false)
    await act(async () => await press(confirm()))
    expect(mocks.accept).toHaveBeenCalledWith(offer.id, 'member-b', offer.version, {
        taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: ['player-a'], rosterMoves: [],
    })
    expect(view.baseElement.textContent).toContain('Waiting for review and execution.')
    await act(async () => view.unmount())
})

it.each(['card', 'details'])('opens valid acceptance from %s and saves an optional incoming IR move', async entry => {
    const { TradeOfferRow } = await import('@/components/trades/TradeListRow')
    const offer = trade({ status: 'pending', completedAt: null, version: 6, routedItems: [{
        kind: 'player', playerId: 'incoming-ir', playerName: 'Kentavious Caldwell-Pope', nbaTeam: 'MEM', position: 'SG',
        injuryStatus: 'Out', fromMemberId: 'member-a', toMemberId: 'member-b',
    }] })
    const own: TradeRosterPreview = { memberId: 'member-b', teamName: 'Team B', limits: { active: 2, ir: 1, taxi: 1 },
        roster: [{ playerId: 'incoming-ir', name: 'Kentavious Caldwell-Pope', location: 'active' }],
        drops: [], moves: [], legal: true, error: null, reasons: [], unavailableDestinations: { 'incoming-ir': { taxi: 'Not eligible' } } }
    mocks.roster.mockResolvedValue([])
    mocks.read.mockResolvedValue([own, { ...own, memberId: 'member-a', legal: false, error: 'Full' }])
    mocks.accept.mockClear()
    mocks.accept.mockResolvedValue(undefined)
    const actions = { acting: false, onAccept: vi.fn(), onReject: vi.fn(), onVeto: vi.fn(), onWithdraw: vi.fn() }
    let view!: RenderResult
    await act(async () => { view = render(entry === 'card' ? React.createElement(TradeOfferRow, {
        item: { _type: 'trade', trade: offer }, myMemberId: 'member-b', tab: 'offers', tradeVetoMode: 'member_vote',
        isCommissioner: false, ...actions, onAnalyze: vi.fn(), onOpen: vi.fn(),
    }) : React.createElement(TradeDetailsPanel, { context: { trade: offer, myMemberId: 'member-b', tab: 'offers' },
        actions, onAnalyze: vi.fn() })) })
    await act(async () => await press(findByLabel(view.baseElement, 'Accept trade with Team A')))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
    const accept = () => findByTestId(view.baseElement, 'trade-confirm-accept')
    expect((accept() as HTMLButtonElement).disabled).toBe(false)
    expect(mocks.accept).not.toHaveBeenCalled()
    await act(async () => await press(findByLabel(view.baseElement, 'Kentavious Caldwell-Pope: ir')))
    expect((accept() as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
    expect((accept() as HTMLButtonElement).disabled).toBe(false)
    await act(async () => await press(accept()))
    expect(mocks.accept).toHaveBeenCalledWith(offer.id, 'member-b', offer.version, {
        taxiPlayerIds: [], irPlayerIds: ['incoming-ir'], dropPlayerIds: [], rosterMoves: [],
    })
    await act(async () => view.unmount())
})

it.each([false, true])('keeps revaluation independent from snapshot mutation gates, busy=%s', async busy => {
    const onAnalyze = vi.fn()
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(TradeDetailsPanel, {
        context: { trade: trade(), myMemberId: 'member-b', tab: 'history' },
        actions: { acting: true, onAccept: vi.fn(), onReject: vi.fn(), onVeto: vi.fn(), onWithdraw: vi.fn() },
        analysisDisabled: busy, onAnalyze,
    })) })
    const revalue = findByLabel(view.baseElement, 'Revalue this trade with current inputs')
    expect((revalue as HTMLButtonElement).disabled).toBe(busy)
    expect(a11yState(revalue).disabled ?? false).toBe(busy)
    if (!busy) {
        await act(async () => await press(revalue))
        expect(onAnalyze).toHaveBeenCalledOnce()
    }
    await act(async () => view.unmount())
})

// A valid preview must not authorize a queued trade write after Offers switches to a saved snapshot.
it.each(['row', 'details', 'fix'])('blocks the final %s write when the open review loses eligibility', async entry => {
    const { TradeOfferRow } = await import('@/components/trades/TradeListRow')
    const offer = trade({ status: entry === 'fix' ? 'accepted' : 'pending', completedAt: null,
        rosterFix: entry === 'fix' ? { rule: 'active_slots', count: 1, limit: 16 } : null })
    mocks.accept.mockClear()
    mocks.save.mockClear()
    mocks.roster.mockResolvedValue([])
    mocks.read.mockResolvedValue([{ memberId: 'member-b', teamName: 'Team B', legal: true, reasons: [], error: null,
        limits: { active: 16, ir: 2, taxi: 3 }, roster: [], drops: [], moves: [] }])
    const actions = { onAccept: vi.fn(), onReject: vi.fn(), onVeto: vi.fn(), onWithdraw: vi.fn() }
    const screen = (disabled: boolean) => entry === 'row' ? React.createElement(TradeOfferRow, {
        item: { _type: 'trade', trade: offer }, myMemberId: 'member-b', tab: 'offers', isCommissioner: false,
        ...actions, acting: false, decisionsDisabled: disabled, onAnalyze: vi.fn(),
    }) : React.createElement(TradeDetailsPanel, { context: { trade: offer, myMemberId: 'member-b', tab: 'offers' },
        actions: { ...actions, acting: disabled }, onAnalyze: vi.fn() })
    const view = render(screen(false))
    vi.useFakeTimers()
    try {
        const open = entry === 'fix' ? buttonsNamed(view.baseElement, 'Make it legal')[0] : findByLabel(view.baseElement, 'Accept trade with Team A')
        await act(async () => await press(open))
        await act(async () => { await vi.runOnlyPendingTimersAsync() })
        const submit = () => findByTestId(view.baseElement, 'trade-confirm-accept') as HTMLButtonElement
        expect(submit().disabled).toBe(false)
        view.rerender(screen(true))
        expect(submit().disabled).toBe(true)
        await act(async () => submit().click())
        expect(mocks.accept).not.toHaveBeenCalled()
        expect(mocks.save).not.toHaveBeenCalled()
    } finally { view.unmount(); vi.useRealTimers() }
})

it.each(['another action starts', 'the trade changes'])('sends an open cancellation from saved Offers or says why not after %s', async change => {
    mocks.withdraw.mockClear(); mocks.alert.mockClear()
    let confirm!: () => Promise<void>
    mocks.confirm.mockImplementation((_title, _message, callback) => { confirm = callback })
    const offer = trade({ status: 'accepted', vetoWindowExpiresAt: new Date(Date.now() + 3600000).toISOString() })
    const screen = (acting: boolean, version = offer.version) => React.createElement(TradeDetailsPanel, {
        context: { trade: { ...offer, version }, myMemberId: 'member-a', tab: 'offers' }, onAnalyze: vi.fn(),
        actions: { acting, onAccept: vi.fn(), onReject: vi.fn(), onVeto: vi.fn(), onWithdraw: vi.fn() },
    })
    const view = render(screen(false))
    try {
        await act(async () => await press(buttonsNamed(view.baseElement, 'Cancel trade')[0]))
        const changed = change === 'the trade changes'
        view.rerender(screen(!changed, offer.version + Number(changed)))
        await act(async () => { await confirm() })
        expect(mocks.withdraw).toHaveBeenCalledTimes(changed ? 0 : 1)
        expect(mocks.alert.mock.calls).toEqual(changed ? [['Trade not cancelled', expect.any(String)]] : [])
    } finally { view.unmount() }
})
