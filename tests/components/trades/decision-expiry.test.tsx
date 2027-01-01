// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { Activity, createContext, useContext } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Trades from '@/components/screens/tabs/trades'
import { TradeReviewCancellation } from '@/components/trades/TradeReviewCancellation'
import { FeedbackProvider } from '@/components/ui/feedback'
import type { Trade } from '@/lib/trades'
import { trade } from '@/tests/helpers/fixtures'

const data = vi.hoisted(() => ({ read: vi.fn(), post: vi.fn(), refresh: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/shared/api', () => ({ apiPost: data.post }))
vi.mock('@/lib/cache/screen-cache', async (original) => ({
    ...(await original<object>()),
    readScreenView: data.read,
}))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => {
        const { memberId, member, league } = useContext(Offers).context
        const current = { id: memberId, ...member }
        return { current, currentLeague: league, memberships: [current], online: true }
    },
}))
vi.mock('@/hooks/use-trades-feed', () => ({ useTradesFeed: () => useContext(Offers) }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({}) }))
vi.mock('@/hooks/use-trade-history-feed', () => ({ useTradeHistoryFeed: () => useContext(Offers) }))
vi.mock('@/hooks/use-trade-block', () => ({
    useTradeBlock: () => ({ items: [], roster: [], picks: [] }),
}))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/hooks/use-trade-window', () => ({ useTradeWindow: () => ({ tradingClosed: false }) }))
vi.mock('@/hooks/use-roster-hold-ready', () => ({ useRosterHoldReady: () => true }))
vi.mock('@/hooks/use-roster-legality', () => ({
    useRosterLegality: () => ({ modalProps: { visible: false } }),
}))

const expiresAt = '2026-09-01T02:00:00Z'
const pending = trade({ status: 'pending', completedAt: null, expiresAt })
function offers(memberId: string, trades: Trade[]) {
    return {
        hasData: true,
        hasMore: false,
        trades,
        refresh: data.refresh,
        context: {
            leagueId: 'league',
            memberId,
            member: { role: 'manager' },
            league: { id: 'league', trade_veto_mode: 'disabled' },
        },
        offerCounts: {
            incoming: memberId === 'member-b' ? trades.length : 0,
            waiting: memberId === 'member-a' ? trades.length : 0,
            vetoes: 0,
            fixes: 0,
            review: 0,
            validUntil: trades[0]?.expiresAt ?? null,
        },
    }
}
const Offers = createContext(offers('', []))
const click = (button: HTMLElement) =>
    act(async () => {
        fireEvent.click(button)
    })
const confirm = (name: string) => {
    const dialog = screen.getByRole('dialog', { name: new RegExp(name, 'i') })
    return click(within(dialog).getByRole('button', { name }))
}

beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(expiresAt) - 1000)
})
afterEach(() => {
    vi.useRealTimers()
})

describe.each([
    ['Reject', 'member-b'],
    ['Withdraw', 'member-a'],
])('%s', (action, memberId) => {
    const view = (trades: Trade[], owner = memberId, tab: 'visible' | 'hidden' = 'visible') => (
        <MemoryRouter initialEntries={['/trades']}>
            <FeedbackProvider>
                <Offers value={offers(owner, trades)}>
                    <Activity mode={tab}>
                        <Trades />
                    </Activity>
                </Offers>
            </FeedbackProvider>
        </MemoryRouter>
    )
    const button = { name: new RegExp(`${action} trade with`) }
    const open = async (offer = pending) => {
        const tree = render(view([offer]))
        await click(screen.getByRole('button', button))
        expect(data.post).not.toHaveBeenCalled()
        return tree
    }

    it('does not send an open decision after expiry and a successful empty refresh', async () => {
        const tree = await open()
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1000)
        })
        expect(data.refresh).toHaveBeenCalledOnce()
        tree.rerender(view([]))
        expect(screen.queryByRole('button', button)).toBeNull()
        expect(screen.getAllByText(/no open offers/i).length).toBeGreaterThan(0)
        data.read.mockResolvedValueOnce(offers(memberId, []))
        await confirm(action)
        expect(data.post).not.toHaveBeenCalled()
    })

    it('checks the deadline again when a pending row comes back at the cutoff', async () => {
        const check = Promise.withResolvers<ReturnType<typeof offers>>()
        data.read.mockReturnValueOnce(check.promise)
        await open()
        await confirm(action)
        vi.setSystemTime(Date.parse(expiresAt))
        await act(async () => {
            check.resolve(offers(memberId, [pending]))
        })
        expect(data.post).not.toHaveBeenCalled()
        expect(screen.getByText(/nothing was sent/i)).toBeTruthy()
    })

    it.each(['replaced', 'missing', 'wrong member', 'failed read'])(
        'does not send against a stale list after a %s result',
        async (change) => {
            await open()
            const next = change === 'replaced' ? { ...pending, replacedByTradeId: 'new' } : pending
            if (change === 'failed read') data.read.mockRejectedValueOnce(new Error('Check failed'))
            else
                data.read.mockResolvedValueOnce(
                    offers(
                        change === 'wrong member' ? 'other' : memberId,
                        change === 'missing' ? [] : [next],
                    ),
                )
            await confirm(action)
            expect(data.post).not.toHaveBeenCalled()
            expect(
                screen.getByText(change === 'failed read' ? 'Check failed' : /nothing was sent/i),
            ).toBeTruthy()
        },
    )

    it('honors the current team’s answer and proposer status', async () => {
        const updated = trade({
            ...pending,
            proposerMemberId: 'other',
            participants: [
                {
                    memberId,
                    teamName: 'Team',
                    sortOrder: 1,
                    isInitiator: false,
                    acceptedAt: pending.proposedAt,
                },
            ],
        })
        await open()
        data.read.mockResolvedValueOnce(offers(memberId, [updated]))
        await confirm(action)
        expect(data.post).not.toHaveBeenCalled()
    })

    it('abandons an in-flight check when the owner changes', async () => {
        const check = Promise.withResolvers<ReturnType<typeof offers>>()
        data.read.mockReturnValueOnce(check.promise)
        const tree = await open()
        await confirm(action)
        tree.rerender(view([pending], 'other'))
        await act(async () => {
            check.resolve(offers(memberId, [pending]))
        })
        expect(data.post).not.toHaveBeenCalled()
        expect(data.refresh).not.toHaveBeenCalled()
    })

    it.each(['sent', 'refused', 'offer changed'])(
        'finishes once when the tab is left during the check: %s',
        async (outcome) => {
            const check = Promise.withResolvers<ReturnType<typeof offers>>()
            data.read.mockReturnValueOnce(check.promise)
            if (outcome === 'refused') data.post.mockRejectedValueOnce(new Error('Server refused'))
            const tree = await open()
            await confirm(action)
            tree.rerender(view([pending], memberId, 'hidden'))
            await act(async () => {
                check.resolve(offers(memberId, outcome === 'offer changed' ? [] : [pending]))
            })
            expect(data.post).toHaveBeenCalledTimes(outcome === 'offer changed' ? 0 : 1)
            if (outcome === 'refused') expect(screen.getByText('Server refused')).toBeTruthy()
            if (outcome === 'offer changed') expect(screen.getByText(/nothing was sent/i)).toBeTruthy()
        },
    )

    it('finishes once when the person opens History during the check', async () => {
        const check = Promise.withResolvers<ReturnType<typeof offers>>()
        data.read.mockReturnValueOnce(check.promise)
        await open()
        await confirm(action)
        await click(screen.getByRole('tab', { name: 'History' }))
        await act(async () => {
            check.resolve(offers(memberId, [pending]))
        })
        expect(screen.queryByText(/could not/i)).toBeNull()
        expect(data.post).toHaveBeenCalledOnce()
    })

    it('checks the confirmed target and sends once for a current indefinite offer', async () => {
        const live = { ...pending, expiresAt: null }
        data.read.mockResolvedValueOnce(offers(memberId, [live]))
        await open(live)
        await confirm(action)
        expect(data.read).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                accountId: 'account',
                memberId,
                leagueId: 'league',
                screen: 'trades',
                params: expect.objectContaining({
                    tab: 'offers',
                    offerDecisions: true,
                    offerId: live.id,
                }),
            }),
            { force: true },
        )
        expect(data.post).toHaveBeenCalledExactlyOnceWith(
            `/trades/${live.id}/${action.toLowerCase()}`,
            { memberId },
        )
        expect(data.refresh).toHaveBeenCalledOnce()
    })
})

// Cancelling takes the trade out of the filtered History list, and the list often refreshes before the reply arrives.
it('keeps the open trade and confirms its cancellation after History drops the row', async () => {
    const reply = Promise.withResolvers<void>()
    data.post.mockReturnValueOnce(reply.promise)
    const accepted = trade({ status: 'accepted', completedAt: null, vetoWindowExpiresAt: expiresAt })
    const view = (trades: Trade[]) => (
        <MemoryRouter initialEntries={[`/trades?tab=history&tradeId=${accepted.id}`]}>
            <FeedbackProvider>
                <Offers value={offers('member-a', trades)}>
                    <Trades />
                </Offers>
            </FeedbackProvider>
        </MemoryRouter>
    )
    const tree = render(view([accepted]))
    await click(screen.getByRole('button', { name: 'Cancel trade' }))
    await confirm('Cancel trade')
    expect(data.post).toHaveBeenCalledOnce()
    tree.rerender(view([]))
    expect(screen.getByLabelText('Back to trades')).toBeTruthy()
    await act(async () => reply.resolve())
    expect(screen.getByText('Trade cancelled')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel trade' })).toBeNull()
})

describe('History cancellation', () => {
    const accepted = trade({
        status: 'accepted',
        completedAt: null,
        vetoWindowExpiresAt: expiresAt,
    })
    const view = (row: Trade, disabled = false) => (
        <FeedbackProvider>
            <TradeReviewCancellation trade={row} memberId="member-a" disabled={disabled} />
        </FeedbackProvider>
    )
    const cancel = () => screen.getByRole('button', { name: 'Cancel trade' })

    it('retires the decision at the review deadline without waiting for a refreshed row', async () => {
        render(view(accepted))
        expect(cancel()).toBeTruthy()
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1000)
        })
        expect(screen.queryByRole('button', { name: 'Cancel trade' })).toBeNull()
        expect(data.post).not.toHaveBeenCalled()
    })

    // The error was dropped with the old row, which left Cancel trade looking as if it had never been pressed.
    it.each([
        ['the row refreshes', { ...accepted, version: 2 }, false],
        ['the connection drops', accepted, true],
    ])('says a cancellation failed after %s', async (_change, row, disabled) => {
        const reply = Promise.withResolvers<void>()
        data.post.mockReturnValueOnce(reply.promise)
        const tree = render(view(accepted))
        await click(cancel())
        await confirm('Cancel trade')
        tree.rerender(view(row, disabled))
        await act(async () => reply.reject(new Error('This trade can no longer be cancelled.')))
        expect(screen.getByText('This trade can no longer be cancelled.')).toBeTruthy()
    })

    it.each(['elapsed', 'replaced', 'completed', 'new version'])(
        'explains the change when the confirmed trade is %s',
        async (change) => {
            const tree = render(view(accepted))
            await click(cancel())
            if (change === 'elapsed') vi.setSystemTime(Date.parse(expiresAt))
            if (change === 'replaced')
                tree.rerender(view({ ...accepted, replacedByTradeId: 'other' }))
            if (change === 'completed') tree.rerender(view({ ...accepted, status: 'completed' }))
            if (change === 'new version') tree.rerender(view({ ...accepted, version: 2 }))
            await confirm('Cancel trade')
            expect(data.post).not.toHaveBeenCalled()
            expect(screen.getByText(/not cancelled/i)).toBeTruthy()
        },
    )
})
