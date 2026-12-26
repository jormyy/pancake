// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TradeActionButtons, tradeCardModel } from '@/components/trades/TradeCard'
import { RosterHoldWarning } from '@/components/roster/RosterHoldWarning'
import { useRosterHoldReady } from '@/hooks/use-roster-hold-ready'
import { useRosterHoldCheck } from '@/hooks/use-roster-hold-check'
import { useTradeActions } from '@/hooks/use-trade-actions'
import { RequestError } from '@/lib/shared/errors'
import { trade } from './helpers/fixtures'
import { labelOf, press, pressables } from './helpers/dom-tree'

const mocks = vi.hoisted(() => ({ apiPost: vi.fn(), apiReadPost: vi.fn(), confirm: vi.fn(), alert: vi.fn() }))
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn(), canGoBack: () => false }) }))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: 'MaterialIcons' }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: vi.fn() } }))
vi.mock('@/lib/shared/api', () => ({ apiPost: mocks.apiPost, apiReadPost: mocks.apiReadPost }))
vi.mock('@/lib/alert', () => ({ confirmAction: mocks.confirm, showAlert: mocks.alert, showSuccess: vi.fn() }))
vi.mock('@/components/Motion', () => ({
    PressButton: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('button', props, children),
    MotionView: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('div', props, children),
}))
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: (props: Record<string, unknown>) => React.createElement(mockHost('Avatar'), props) }) })
vi.mock('@/components/trades/MultiTeamTradeOverview', () => ({ MultiTeamTradeOverview: () => null }))
vi.mock('@/components/trades/SavedTradeEstimate', () => ({ SavedTradeEstimate: () => null }))

const labelsOf = (renderer: RenderResult) => pressables(renderer.baseElement).map(labelOf)
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }

const offerFor = (acceptedMember: string, waitingMember: string) => trade({
    id: 'trade-1',
    status: 'pending',
    isMultiTeam: true,
    proposerMemberId: acceptedMember,
    participants: [
        { memberId: acceptedMember, teamName: 'Team A', sortOrder: 0, isInitiator: true, acceptedAt: '2026-08-27T00:00:00Z' },
        { memberId: waitingMember, teamName: 'Team B', sortOrder: 1, isInitiator: false, acceptedAt: null },
        { memberId: `${waitingMember}-c`, teamName: 'Team C', sortOrder: 2, isInitiator: false, acceptedAt: null },
    ],
})

const conflict = {
    tradeId: 'trade-1',
    version: 2,
    holderTeamName: 'Team A',
    partnerTeamNames: ['Team B'],
    canWithdraw: true,
    message: 'Your accepted trade with Team B needs this roster spot. Add a drop or undo your acceptance.',
}

function TradeProbe({ offer, memberId }: { offer: ReturnType<typeof trade>; memberId: string }) {
    const holdReady = useRosterHoldReady(memberId)
    const actions = useTradeActions({ memberId, leagueId: 'league', onAction: () => undefined })
    const model = tradeCardModel({ trade: offer, myMemberId: memberId, tab: 'offers', holdReady })
    return React.createElement(TradeActionButtons, { trade: offer, model, actions: {
        acting: actions.busyTradeId !== null,
        onAccept: vi.fn(),
        onReject: vi.fn(),
        onVeto: vi.fn(),
        onWithdraw: vi.fn(),
        onUndoAcceptance: () => actions.undoAcceptance(offer),
    } })
}

function ClaimProbe({ memberId }: { memberId: string }) {
    const hold = useRosterHoldCheck({ memberId, addPlayerId: 'target' })
    return React.createElement(RosterHoldWarning, { conflicts: hold.conflicts, onUndoAcceptance: hold.undoAcceptance,
        undoingTradeId: hold.undoingTradeId, notice: hold.undoNotice })
}

let renderer: RenderResult | undefined
beforeEach(() => {
    vi.clearAllMocks()
    mocks.confirm.mockImplementation((_title, _message, onConfirm) => onConfirm())
    mocks.apiPost.mockResolvedValue({ ok: true, tradeId: 'trade-1' })
})
afterEach(async () => { if (renderer) await act(async () => { renderer?.unmount() }); renderer = undefined })

describe('old backend without the roster-hold endpoints', () => {
    it('keeps the old trade card and claim warning and never retracts', async () => {
        mocks.apiReadPost.mockRejectedValue(new RequestError('Not found', { code: 'not_found' }))
        const offer = offerFor('old-a', 'old-b')

        await act(async () => { renderer = render(React.createElement(TradeProbe, { offer, memberId: 'old-a' })) })
        await flush()
        expect(labelsOf(renderer!)).not.toContain('Undo your acceptance of the trade with 3-team trade')
        await act(async () => { renderer!.unmount() })
        renderer = undefined

        await act(async () => { renderer = render(React.createElement(TradeProbe, { offer, memberId: 'old-b' })) })
        await flush()
        expect(labelsOf(renderer!)).toContain('Accept trade with 3-team trade')
        expect(labelsOf(renderer!)).toContain('Reject trade with 3-team trade')
        expect(labelsOf(renderer!)).toContain('Counter trade with 3-team trade')
        await act(async () => { renderer!.unmount() })
        renderer = undefined

        await act(async () => { renderer = render(React.createElement(ClaimProbe, { memberId: 'old-a' })) })
        await flush()
        expect(renderer!.baseElement.textContent).not.toContain(conflict.message)
        expect(labelsOf(renderer!)).not.toContain('Undo acceptance of the trade with Team B')
        expect(mocks.apiPost).not.toHaveBeenCalled()
    })
})

describe('ready backend with the roster-hold endpoints', () => {
    it('shows Undo acceptance and sends the undo with the offer version while the other actions stay put', async () => {
        mocks.apiReadPost.mockImplementation(async (path: string, body: { addPlayerId?: string }) => {
            if (path !== '/waivers/roster-hold-check') throw new Error(`unexpected ${path}`)
            return body.addPlayerId ? { conflicts: [conflict] } : { conflicts: [] }
        })
        const offer = offerFor('ready-a', 'ready-b')

        await act(async () => { renderer = render(React.createElement(TradeProbe, { offer, memberId: 'ready-a' })) })
        await flush()
        expect(labelsOf(renderer!)).toContain('Undo your acceptance of the trade with 3-team trade')
        await act(async () => {
            fireEvent.click(pressables(renderer!.baseElement)
                .find(node => labelOf(node) === 'Undo your acceptance of the trade with 3-team trade')!)
        })
        await flush()
        expect(mocks.apiPost).toHaveBeenCalledWith('/trades/trade-1/retract-acceptance', { memberId: 'ready-a', version: 1 })
        await act(async () => { renderer!.unmount() })
        renderer = undefined

        await act(async () => { renderer = render(React.createElement(TradeProbe, { offer, memberId: 'ready-b' })) })
        await flush()
        expect(labelsOf(renderer!)).toContain('Accept trade with 3-team trade')
        expect(labelsOf(renderer!)).toContain('Reject trade with 3-team trade')
        expect(labelsOf(renderer!)).toContain('Counter trade with 3-team trade')
        await act(async () => { renderer!.unmount() })
        renderer = undefined

        await act(async () => { renderer = render(React.createElement(ClaimProbe, { memberId: 'ready-a' })) })
        await flush()
        expect(renderer!.baseElement.textContent).toContain(conflict.message)
        expect(labelsOf(renderer!)).toContain('Undo acceptance of the trade with Team B')
        await act(async () => {
            press(pressables(renderer!.baseElement)
                .find(node => labelOf(node) === 'Undo acceptance of the trade with Team B')!)
        })
        await flush()
        expect(mocks.apiPost).toHaveBeenCalledWith('/trades/trade-1/retract-acceptance', { memberId: 'ready-a', version: 2 })
    })
})
