import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
import { isTradeVisibleOnScreen, type Trade } from '@/lib/trades'
import { normalizeTradeTab } from '@/lib/trade-ui-model'
import { buildTradeList, buildTradeScreenModel, selectTradeScreenSections, tradeScreenResource } from '@/lib/trades-screen-model'
import { storedDraftYear } from '@/lib/picks'

const NOW = Date.parse('2026-07-09T12:00:00Z')

function trade(overrides: Partial<Trade> = {}): Trade {
    return {
        id: 'trade-1',
        status: 'pending',
        proposedAt: '2026-07-09T10:00:00Z',
        acceptedAt: null,
        vetoWindowExpiresAt: null,
        completedAt: null,
        vetoedAt: null,
        expiresAt: null,
        notes: null,
        proposerMemberId: 'proposer',
        proposerTeamName: 'Proposer',
        recipientMemberId: 'recipient',
        recipientTeamName: 'Recipient',
        isMultiTeam: false,
        participants: [],
        parentTradeId: null,
        counteredFromTradeId: null,
        editedFromTradeId: null,
        replacedByTradeId: null,
        version: 1,
        proposerFaabAmount: 0,
        recipientFaabAmount: 0,
        myVetoed: false,
        routedItems: [],
        ...overrides,
    }
}

const listBase = {
    vetoableTrades: [], incomingTrades: [], outgoingTrades: [], historyTrades: [],
    picks: [], tradesLoading: false, myBlockItems: [], blockLoading: false,
    blockRoster: [], leagueBlockItems: [],
}

// Offers must separate decisions from waiting conversations without changing History or Block.
describe('trade screen read model', () => {
    it('keeps every trade involving the current member', () => {
        expect(isTradeVisibleOnScreen(trade(), 'proposer', NOW)).toBe(true)
        expect(isTradeVisibleOnScreen(trade({
            isMultiTeam: true,
            participants: [{ memberId: 'third', teamName: 'Third', sortOrder: 2, isInitiator: false, acceptedAt: null }],
        }), 'third', NOW)).toBe(true)
    })

    it('includes only live veto windows for nonparticipants', () => {
        expect(isTradeVisibleOnScreen(trade({
            status: 'accepted',
            vetoWindowExpiresAt: '2026-07-09T13:00:00Z',
        }), 'observer', NOW)).toBe(true)
        expect(isTradeVisibleOnScreen(trade({
            status: 'accepted',
            vetoWindowExpiresAt: '2026-07-09T11:00:00Z',
        }), 'observer', NOW)).toBe(false)
        expect(isTradeVisibleOnScreen(trade(), 'observer', NOW)).toBe(false)
    })

    it('emits no empty rows while the resource is in error', () => {
        const failed = buildTradeList({ ...listBase, tab: 'offers', tradesError: true })
        expect(failed.filter((row) => row._type === 'empty')).toEqual([])
        expect(failed.filter((row) => row._type === 'header').map((row) => row.label)).toEqual([])
        const block = buildTradeList({ ...listBase, tab: 'block', blockError: true })
        expect(block.some((row) => row._type === 'empty')).toBe(false)
        const history = buildTradeList({ ...listBase, tab: 'history', tradesError: true })
        expect(history.some((row) => row._type === 'empty')).toBe(false)
        const withRows = buildTradeList({ ...listBase, tab: 'offers', tradesError: true, incomingTrades: [trade({ id: 'live' })] })
        expect(withRows.some((row) => row._type === 'trade' && row.trade.id === 'live')).toBe(true)
        expect(withRows.some((row) => row._type === 'empty')).toBe(false)
        expect(buildTradeList({ ...listBase, tab: 'offers' }).filter((row) => row._type === 'empty')).toHaveLength(0)
    })

    it('keeps actionable veto trades ahead of incoming and outgoing sections', () => {
        const rows = buildTradeList({
            ...listBase,
            tab: 'offers',
            vetoableTrades: [trade({ id: 'veto' })],
            incomingTrades: [trade({ id: 'incoming' })],
            outgoingTrades: [trade({ id: 'outgoing' })],
        })
        expect(rows.map((row) => row._type === 'trade' ? row.trade.id : row._type === 'header' ? row.label : row._type)).toEqual([
            'Veto window', 'veto', 'Incoming', 'incoming', 'Waiting on others', 'outgoing',
        ])
    })

    it('keeps recorded, disabled and unknown veto permissions in review until the exact closing instant', () => {
        // Before activation the server can still return an incomplete window that belongs only in History.
        const incomplete = trade({ id: 'incomplete', status: 'accepted', vetoWindowExpiresAt: '2026-07-09T13:00:00Z' })
        const window = trade({ ...incomplete, id: 'trade-1', routedItems: [
            { kind: 'faab', amount: 5, fromMemberId: 'proposer', toMemberId: 'recipient' },
        ] })
        const thirdParty = trade({ ...window, id: 'three-team', isMultiTeam: true, routedItems: [
            ...window.routedItems, { kind: 'faab', amount: 2, fromMemberId: 'recipient', toMemberId: 'observer' },
        ] })
        const select = (tradeVetoMode?: 'member_vote' | 'commissioner' | 'disabled', isCommissioner = false, now = NOW) =>
            selectTradeScreenSections([incomplete, thirdParty, window, { ...window, id: 'recorded', myVetoed: true }], [], 'observer',
                { tradeVetoMode, isCommissioner, now })
        expect(select('member_vote').vetoableTrades).toEqual([window])
        expect(select('commissioner', true).vetoableTrades).toEqual([window])
        for (const groups of [select(), select('commissioner'), select('disabled', true)]) {
            expect(groups.reviewTrades.map(row => row.id)).toEqual(['trade-1', 'recorded'])
            expect(groups.vetoableTrades).toEqual([])
        }
        const closed = select('member_vote', false, Date.parse(window.vetoWindowExpiresAt!))
        expect([...closed.vetoableTrades, ...closed.reviewTrades]).toEqual([])
    })

    it('moves a partial acceptance back to replies on undo and skips expired and replaced offers', () => {
        const party = { memberId: 'third', teamName: 'Third', sortOrder: 2, isInitiator: false, acceptedAt: '2026-07-09T11:00:00Z' }
        const pending = trade({ isMultiTeam: true, participants: [party] })
        const undo = { ...pending, id: 'undone', participants: [{ ...party, acceptedAt: null }] }
        const held = trade({ id: 'held', status: 'accepted', participants: [party], rosterFix: { rule: 'active_slots', count: 1, limit: 16 } })
        const groups = selectTradeScreenSections([pending, undo, held,
            { ...held, id: 'other', rosterFix: null, completionFailureReason: 'Another roster is full' },
            { ...undo, id: 'expired', expiresAt: new Date(NOW).toISOString() },
            { ...pending, id: 'replaced', replacedByTradeId: 'new' }], [], 'third', { now: NOW })
        expect(groups.outgoingTrades).toEqual([pending])
        expect(groups.incomingTrades).toEqual([undo])
        expect(groups.fixTrades).toEqual([held])
    })

    it('classifies trades and owned block items in one read-model pass', () => {
        const sections = selectTradeScreenSections([
            trade({ id: 'incoming' }),
            trade({ id: 'outgoing', proposerMemberId: 'recipient', recipientMemberId: 'other' }),
            trade({ id: 'history', status: 'completed' }),
        ], [{
            id: 'block', memberId: 'recipient', teamName: 'Recipient', note: null,
            updatedAt: '2026-07-09T10:00:00Z', asset: { kind: 'pick', pickId: 'pick-a', seasonYear: storedDraftYear(2027), round: 1, originalTeamName: 'A' },
        }], 'recipient')
        expect(sections.incomingTrades.map((item) => item.id)).toEqual(['incoming'])
        expect(sections.outgoingTrades.map((item) => item.id)).toEqual(['outgoing'])
        expect(sections.historyTrades.map((item) => item.id)).toEqual(['history'])
        expect(sections.myBlockItems.map((item) => item.id)).toEqual(['block'])
    })

    it('lists other teams before your listings without duplicating owned assets', () => {
        const mine = { id: 'mine', memberId: 'recipient', teamName: 'Recipient', note: null,
            updatedAt: '2026-07-09T10:00:00Z', asset: { kind: 'pick' as const, pickId: 'pick-a', seasonYear: storedDraftYear(2027), round: 1, originalTeamName: 'A' } }
        const other = { ...mine, id: 'other', memberId: 'other' }
        const rows = buildTradeList({ ...listBase, tab: 'block', myBlockItems: [mine], leagueBlockItems: [mine, other] })
        expect(rows.map(row => row._type === 'header' ? row.label : row._type === 'blockItem' ? row.item.id : row._type))
            .toEqual(['League listings', 'other', 'Your listings', 'mine'])
    })

    it('redirects removed trade sections to their current sections', () => {
        for (const alias of ['picks']) expect(normalizeTradeTab(alias)).toBe('offers')
        for (const alias of ['leagueBlock', 'my-block']) expect(normalizeTradeTab(alias)).toBe('block')
    })

    it('assigns each tab to exactly one retryable resource owner', () => {
        expect(tradeScreenResource('block')).toBe('block')
        expect(tradeScreenResource('offers')).toBe('trades')
        expect(tradeScreenResource('history')).toBe('history')
    })

    it('uses the separately owned history feed without changing offer classification', () => {
        const history = trade({ id: 'history', status: 'completed' })
        const model = buildTradeScreenModel({
            ...listBase,
            tab: 'history',
            trades: [trade({ id: 'incoming' })],
            historyTrades: [history],
            blockItems: [],
            memberId: 'recipient',
        })
        expect(model.historyTrades.map(({ id }) => id)).toEqual(['history'])
        expect(model.incomingTrades.map(({ id }) => id)).toEqual(['incoming'])
    })
})
