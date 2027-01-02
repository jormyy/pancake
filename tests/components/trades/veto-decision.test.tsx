// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { Activity, createContext, useContext } from 'react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Trades from '@/components/screens/tabs/trades'
import { FeedbackProvider } from '@/components/ui/feedback'
import { storedDraftYear } from '@/lib/picks'
import { trade } from '@/tests/helpers/fixtures'
import type { TradeVetoMode } from '@/types/app'
import type { LeagueMemberRole } from '@/types/database'

const data = vi.hoisted(() => ({
    league: vi.fn(),
    read: vi.fn(),
    post: vi.fn(),
    refresh: vi.fn(),
    linked: vi.fn(),
}))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/shared/api', () => ({ apiPost: data.post }))
vi.mock('@/lib/cache/screen-cache', async (original) => ({
    ...(await original<object>()),
    readScreenView: data.read,
}))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: data.league }))
vi.mock('@/hooks/use-trades-feed', () => ({ useTradesFeed: () => useContext(Offers) }))
vi.mock('@/hooks/use-screen-view', () => ({
    useScreenView: (scope: unknown) => (scope ? data.linked() : {}),
}))
vi.mock('@/hooks/use-trade-history-feed', () => ({ useTradeHistoryFeed: () => ({ trades: [] }) }))
vi.mock('@/hooks/use-trade-block', () => ({
    useTradeBlock: () => ({ items: [], roster: [], picks: [] }),
}))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/hooks/use-trade-window', () => ({ useTradeWindow: () => ({ tradingClosed: false }) }))
vi.mock('@/hooks/use-roster-hold-ready', () => ({ useRosterHoldReady: () => true }))
vi.mock('@/hooks/use-roster-legality', () => ({
    useRosterLegality: () => ({ modalProps: { visible: false } }),
}))

const accepted = trade({
    status: 'accepted',
    acceptedAt: '2026-08-28T00:00:00Z',
    completedAt: null,
    vetoWindowExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    routedItems: [{ kind: 'faab', amount: 25, fromMemberId: 'member-a', toMemberId: 'member-b' }],
})

function offers(
    role: LeagueMemberRole,
    mode: TradeVetoMode = 'member_vote',
    memberId = 'observer',
) {
    const available = mode === 'member_vote' || (mode === 'commissioner' && role !== 'manager')
    return {
        hasData: true,
        hasMore: false,
        trades: [accepted],
        refresh: data.refresh,
        context: {
            memberId,
            leagueId: 'league',
            member: { role },
            league: { trade_veto_mode: mode },
        },
        offerCounts: {
            incoming: 0,
            vetoes: Number(available),
            review: Number(!available),
            fixes: 0,
            waiting: 0,
            validUntil: accepted.vetoWindowExpiresAt,
        },
    }
}

const Offers = createContext<ReturnType<typeof offers> | null>(null)

function show(view: ReturnType<typeof offers>, path = '/trades', tab: 'visible' | 'hidden' = 'visible') {
    // The league switcher can still have the opposite role and old settings when Offers has refreshed.
    const manager = view.context.member.role === 'manager'
    const current = { id: view.context.memberId, role: manager ? 'commissioner' : 'manager' }
    data.league.mockReturnValue({
        current,
        currentLeague: { id: 'league', trade_veto_mode: 'disabled' },
        memberships: [current],
        isCommissioner: manager,
        online: true,
    })
    data.read.mockResolvedValue(view)
    return (
        <MemoryRouter initialEntries={[path]}>
            <FeedbackProvider>{null}</FeedbackProvider>
            <Offers value={view}>
                <Activity mode={tab}>
                    <Trades />
                </Activity>
            </Offers>
        </MemoryRouter>
    )
}

const action = () => screen.getByRole('button', { name: /veto/i })
const dialog = () => screen.getByRole('dialog', { name: /veto/i })
const click = (button: HTMLElement) =>
    act(async () => {
        fireEvent.click(button)
    })
const confirm = () => click(within(dialog()).getByRole('button', { name: /veto|cast vote/i }))

beforeEach(() => {
    vi.clearAllMocks()
})

it('uses the role returned with a linked offer beyond the first page', async () => {
    const latest = offers('co_commissioner')
    const view = show(
        { ...offers('manager'), trades: [], hasMore: true },
        '/trades?tradeId=trade-1',
    )
    data.linked.mockReturnValue({ data: latest, loaded: true })
    data.read.mockResolvedValue(latest)
    render(view)
    expect(action().textContent).toBe('Veto now')
    await click(action())
    expect(dialog().textContent).toContain('co-commissioner')
    await confirm()
    expect(data.post).toHaveBeenCalledOnce()
})

// A stale list still holds the role from before, and a refresh empties what the linked offer said for a moment.
it.each(['goes back to the list', 'waits while the offer refreshes'])(
    'sends a decision on a linked offer once when the person %s',
    async (change) => {
        const latest = offers('co_commissioner')
        const list = { ...offers('manager'), trades: [], hasMore: true }
        const path = '/trades?tradeId=trade-1'
        const check = Promise.withResolvers<ReturnType<typeof offers>>()
        data.linked.mockReturnValue({ data: latest, loaded: true })
        const tree = render(show(list, path))
        data.read.mockReturnValueOnce(check.promise)
        await click(action())
        await confirm()
        if (change === 'goes back to the list') await click(screen.getByRole('button', { name: 'Back to trades' }))
        else {
            data.linked.mockReturnValue({ data: latest, loaded: true, refreshing: true })
            tree.rerender(show({ ...list }, path))
        }
        await act(async () => check.resolve(latest))
        expect(data.post).toHaveBeenCalledExactlyOnceWith('/trades/trade-1/veto', { memberId: 'observer' })
        expect(screen.queryByText(/could not/i)).toBeNull()
    },
)

const pending = trade({
    status: 'pending',
    completedAt: null,
    routedItems: [{ kind: 'faab', amount: 25, fromMemberId: 'member-a', toMemberId: 'member-b' }],
})
it.each([
    ['Reject', 'member-b'],
    ['Withdraw', 'member-a'],
    ['Vote to veto', 'observer'],
    ['Veto now', 'commissioner'],
])('sends %s once when the person leaves during its check, returns and chooses it again', async (label, memberId) => {
    const role = memberId === 'commissioner' ? 'commissioner' : 'manager'
    const answers = offers(role, 'member_vote', memberId)
    const view = label.toLowerCase().includes('veto') ? answers : { ...answers, trades: [pending] }
    const check = Promise.withResolvers<typeof view>()
    const choose = () => screen.getByRole('button', { name: new RegExp(`^${label}`) })
    const question = () => screen.queryByRole('dialog', { name: /(Trade|\?)$/ })
    const tree = render(show(view))
    data.read.mockReturnValueOnce(check.promise)
    await click(choose())
    await click(within(question()!).getAllByRole('button')[1])
    tree.rerender(<></>)
    tree.rerender(show(view))
    expect(choose().hasAttribute('disabled')).toBe(true)
    await click(choose())
    expect(question()).toBeNull()
    await act(async () => check.resolve(view))
    expect(data.post).toHaveBeenCalledOnce()
    expect(data.refresh).toHaveBeenCalledOnce()
    expect(choose().hasAttribute('disabled')).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
})

describe.each(['Offers', 'Details'])('%s veto decision', (entry) => {
    async function open(view = offers('manager')) {
        const tree = render(show(view))
        if (entry === 'Details') await click(screen.getByRole('button', { name: /show details/i }))
        return tree
    }

    it.each(['manager', 'commissioner'] as const)(
        'shows every route to an outside %s in the decision itself',
        async (role) => {
            const threeTeams = trade({
                ...accepted,
                isMultiTeam: true,
                participants: ['A', 'B', 'C'].map((team, sortOrder) => ({
                    memberId: `member-${team.toLowerCase()}`,
                    teamName: `Team ${team}`,
                    sortOrder,
                    isInitiator: sortOrder === 0,
                    acceptedAt: accepted.acceptedAt,
                })),
                routedItems: [
                    { kind: 'faab', amount: 20, fromMemberId: 'member-a', toMemberId: 'member-b' },
                    { kind: 'faab', amount: 47, fromMemberId: 'member-b', toMemberId: 'member-c' },
                    { kind: 'faab', amount: 10, fromMemberId: 'member-c', toMemberId: 'member-a' },
                    {
                        kind: 'player',
                        playerId: 'player',
                        playerName: 'Alex Green',
                        position: 'PG',
                        nbaTeam: null,
                        fromMemberId: 'member-a',
                        toMemberId: 'member-c',
                    },
                    {
                        kind: 'pick',
                        pickId: 'pick',
                        seasonYear: storedDraftYear(2027),
                        round: 1,
                        originalTeamName: 'Team B',
                        fromMemberId: 'member-c',
                        toMemberId: 'member-b',
                    },
                ],
            })
            await open({ ...offers(role), trades: [threeTeams] })
            expect.soft(screen.queryByText('$47 FAAB')).not.toBeNull()
            expect.soft(action().getAttribute('aria-label')).toMatch(/Team A.*Team B.*Team C/)
            await click(action())
            const prompt = dialog().textContent
            expect.soft(prompt).toContain('Team B gets $20 FAAB from Team A')
            expect.soft(prompt).toContain('Team C gets $47 FAAB from Team B')
            expect.soft(prompt).toContain('Team A gets $10 FAAB from Team C')
            expect.soft(prompt).toContain('Team C gets Alex Green from Team A')
            expect.soft(prompt).toContain('Team B gets 2027 Round 1 (orig. Team B) from Team C')
            expect(prompt).toMatch(
                role === 'manager' ? /vote counts toward/ : /ends this trade immediately/,
            )
            expect(data.read).not.toHaveBeenCalled()
            expect(data.post).not.toHaveBeenCalled()
            await confirm()
            expect(data.post).toHaveBeenCalledExactlyOnceWith('/trades/trade-1/veto', {
                memberId: 'observer',
            })
        },
    )

    it.each([
        ['member_vote', 'commissioner'],
        ['member_vote', 'co_commissioner'],
        ['member_vote', 'manager'],
        ['commissioner', 'commissioner'],
        ['commissioner', 'co_commissioner'],
    ] as const)(
        'explains %s to the current %s before sending only on confirmation',
        async (mode, role) => {
            await open(offers(role, mode))
            const vote = role === 'manager'
            const label = vote ? 'Vote to veto' : 'Veto now'
            if (vote && entry === 'Offers')
                expect(screen.getByRole('group', { name: '1 trade to vote on' })).toBeTruthy()
            expect(action().textContent).toBe(label)
            expect(action().getAttribute('aria-label')).toContain(label)
            await click(action())
            const prompt = dialog()
            expect(prompt.textContent).toMatch(
                vote ? /vote counts toward.*threshold/i : /ends this trade immediately/i,
            )
            if (vote) expect(prompt.textContent).toMatch(/ends the trade/i)
            else expect(prompt.textContent).toMatch(/cannot be undone/i)
            expect(
                within(prompt).getByRole('button', { name: vote ? 'Cast vote' : 'Veto now' }),
            ).toBeTruthy()
            await click(within(prompt).getByRole('button', { name: 'Cancel' }))
            expect(data.read).not.toHaveBeenCalled()
            expect(data.post).not.toHaveBeenCalled()
            expect(data.refresh).not.toHaveBeenCalled()
            await click(action())
            await confirm()
            expect(data.post).toHaveBeenCalledExactlyOnceWith('/trades/trade-1/veto', {
                memberId: 'observer',
            })
            expect(data.refresh).toHaveBeenCalledOnce()
            expect(screen.getByTestId('trade-details-trade-1')).toBeTruthy()
            // The recorded row can be above or below the screen, so the decision itself must say it was saved.
            expect(screen.getByText(vote ? 'Vote recorded.' : 'Trade vetoed.')).toBeTruthy()
        },
    )

    it.each([
        ['manager', 'commissioner'],
        ['manager', 'disabled'],
        ['commissioner', 'disabled'],
        ['co_commissioner', 'disabled'],
    ] as const)('retires an open prompt for %s when the mode becomes %s', async (role, mode) => {
        const tree = await open(offers(role))
        await click(action())
        tree.rerender(show(offers(role, mode)))
        await confirm()
        expect(screen.queryByRole('button', { name: /veto/i })).toBeNull()
        expect(data.post).not.toHaveBeenCalled()
    })

    it.each([offers('co_commissioner'), offers('manager', 'member_vote', 'other')])(
        'retires an open vote across a role or owner switch ($context.memberId, $context.member.role)',
        async (next) => {
            const tree = await open()
            await click(action())
            tree.rerender(show(next))
            tree.rerender(show(offers('manager')))
            await confirm()
            expect(data.read).not.toHaveBeenCalled()
            expect(data.post).not.toHaveBeenCalled()
            expect(screen.getByText(/role in the league changed|switched leagues/)).toBeTruthy()
            expect(data.refresh).not.toHaveBeenCalled()
        },
    )

    it('does not turn a vote into an immediate veto if the manager was promoted since the last read', async () => {
        await open()
        await click(action())
        data.read.mockResolvedValueOnce(offers('commissioner'))
        await confirm()
        expect(data.post).not.toHaveBeenCalled()
        expect(data.refresh).toHaveBeenCalledOnce()
        expect(screen.getByText(/nothing was sent/i)).toBeTruthy()
    })

    it('leaves a recorded vote under review with no second action', async () => {
        const view = offers('manager')
        await open({
            ...view,
            trades: [{ ...accepted, myVetoed: true }],
            offerCounts: { ...view.offerCounts, vetoes: 0, review: 1 },
        })
        expect(screen.getByText(/your vote is recorded/i)).toBeTruthy()
        expect(screen.queryByRole('button', { name: /veto/i })).toBeNull()
    })

    it('does not send a decision when the final check returns a different membership', async () => {
        await open()
        await click(action())
        data.read.mockResolvedValueOnce(offers('manager', 'member_vote', 'other'))
        await confirm()
        expect(data.post).not.toHaveBeenCalled()
        expect(data.refresh).toHaveBeenCalledOnce()
    })

    it('allows a fresh attempt but sends nothing if the final check fails', async () => {
        await open()
        data.read.mockRejectedValueOnce(new Error('Offers unavailable'))
        await click(action())
        await confirm()
        expect(data.post).not.toHaveBeenCalled()
        expect(screen.getByText('Offers unavailable')).toBeTruthy()
        await click(action())
        await confirm()
        expect(data.post).toHaveBeenCalledOnce()
        expect(data.refresh).toHaveBeenCalledOnce()
    })

    it.each([
        ['commissioner', 'sent'],
        ['commissioner', 'refused'],
        ['manager', 'sent'],
        ['manager', 'refused'],
    ] as const)('finishes the %s decision once when the tab is left during the check: %s', async (role, outcome) => {
        const view = offers(role)
        const tree = await open(view)
        const check = Promise.withResolvers<ReturnType<typeof offers>>()
        data.read.mockReturnValueOnce(check.promise)
        if (outcome === 'refused') data.post.mockRejectedValueOnce(new Error('Server refused'))
        await click(action())
        await confirm()
        tree.rerender(show(view, '/trades', 'hidden'))
        await act(async () => check.resolve(view))
        expect(data.post).toHaveBeenCalledExactlyOnceWith('/trades/trade-1/veto', { memberId: 'observer' })
        if (outcome === 'refused') expect(screen.getByText('Server refused')).toBeTruthy()
    })

    it.each((['commissioner', 'manager'] as const).flatMap(role => (entry === 'Details' ? ['Back to trades'] : ['History', 'Block']).map(part => [role, part] as const)))(
        'sends the %s decision once when the person moves to %s during the check',
        async (role, part) => {
            const view = offers(role)
            await open(view)
            const check = Promise.withResolvers<ReturnType<typeof offers>>()
            data.read.mockReturnValueOnce(check.promise)
            await click(action())
            await confirm()
            await click(screen.getByRole(entry === 'Details' ? 'button' : 'tab', { name: part }))
            await act(async () => check.resolve(view))
            expect(screen.queryByText(/could not/i)).toBeNull()
            expect(data.post).toHaveBeenCalledExactlyOnceWith('/trades/trade-1/veto', { memberId: 'observer' })
        },
    )

    it('does not send after the active role changes during the final check', async () => {
        const tree = await open(offers('commissioner'))
        const check = Promise.withResolvers<ReturnType<typeof offers>>()
        data.read.mockReturnValueOnce(check.promise)
        await click(action())
        await confirm()
        expect(data.read).toHaveBeenCalledOnce()
        tree.rerender(show(offers('manager')))
        await act(async () => check.resolve(offers('commissioner')))
        expect(data.post).not.toHaveBeenCalled()
        expect(screen.getByText(/role in the league changed/)).toBeTruthy()
        expect(data.refresh).not.toHaveBeenCalled()
        expect(action().textContent).toBe('Vote to veto')
    })
})
