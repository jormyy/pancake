// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Activity, createContext, useContext } from 'react'
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router'
import { expect, it, vi } from 'vitest'
import { KeptTabs } from '@/components/navigation/KeptTabs'
import Players from '@/components/screens/tabs/players'
import { FeedbackProvider } from '@/components/ui/feedback'
import { WaiversSection } from '@/components/waivers/WaiversSection'
import { isPwaUpdateHeld } from '@/lib/pwa-update-guard'
import { showAlert, showSuccess } from '@/lib/alert'
import type { RosterView } from '@/lib/cache/view-types'
import { memberTransactionState } from '@/tests/helpers/fixtures'

const post = vi.hoisted(() => vi.fn())
vi.mock('@/lib/shared/api', () => ({ apiPost: post }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'manager' } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        memberships: [{ id: 'member' }],
        current: { id: useContext(Waivers).memberId ?? 'member' },
        currentLeague: { id: 'league', waiver_mode: 'faab' },
    }),
}))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => useContext(Waivers) }))

type Reading = {
    memberId?: string
    refresh?: (force: boolean) => Promise<boolean>
    data?: Pick<RosterView, 'claims' | 'transactionState' | 'waiverPriority'>
    loading?: boolean
    refreshing?: boolean
    error?: Error
}
const Waivers = createContext<Reading>({})
const show = (reading: Reading) => (
    <MemoryRouter>
        <Waivers value={reading}>
            <WaiversSection active onFindPlayer={vi.fn()} />
        </Waivers>
    </MemoryRouter>
)

const summary = { waiverPriority: 1, transactionState: memberTransactionState({ faabBalance: 100, weeklyAddCount: 0 }) }
const empty = 'No pending claims or recent results.'

// The first read's fallback arrays are not evidence that the team has no claims.
it.each([
    { reading: { loading: true }, message: 'Loading claims…' },
    { reading: { error: new Error('Load failed') }, message: 'Load failed' },
    { reading: { data: { ...summary, claims: [] } }, message: empty },
])('shows “$message” below Find without claiming a count or listing empty sections', ({ reading, message }) => {
    render(show(reading))
    const find = screen.getByRole('button', { name: 'Find a player to claim' })
    expect(find.compareDocumentPosition(screen.getByText(message)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryAllByRole('heading', { name: /Pending claims|Recent results/ })).toHaveLength(0)
    expect(screen.queryAllByText(/No pending claims|No recent results/)).toHaveLength(message === empty ? 1 : 0)
})

// Cancelling the last pending claim must not collapse a saved result into the empty state.
it('keeps a known zero and the finished player link when a refresh fails', () => {
    const data = {
        ...summary,
        claims: [{
            id: 'outbid', playerId: 'player-71', playerName: 'E2E Player071', playerNbaId: null,
            dropPlayerId: null, dropPlayerName: null, dropPlayerNbaId: null, status: 'failed_priority',
            submittedAt: '2026-12-23T12:00:00Z', processDate: '2026-12-30', processedAt: '2026-12-28T02:30:00Z',
            priorityAtSubmission: 3, bidAmount: 2, claimOrder: 2, failureReason: 'Outbid by a higher priority claim.',
        }],
    }
    const tree = render(show({ data, refreshing: true }))
    const player = () => screen.getByRole('button', { name: `View ${data.claims[0].playerName} stats` })
    const target = player()
    target.focus()
    tree.rerender(show({ data, error: new Error('Load failed') }))
    expect(screen.getByRole('heading', { name: 'Pending claims (0)' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Recent results' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(player()).toBe(target)
    expect(document.activeElement).toBe(target)
})

const pending = {
    id: 'claim', playerId: 'player', playerName: 'Sky Harper', playerNbaId: null,
    dropPlayerId: null, dropPlayerName: null, dropPlayerNbaId: null, status: 'pending',
    submittedAt: '2026-12-23T12:00:00Z', processDate: '2099-01-02', priorityAtSubmission: 1,
    bidAmount: 10, claimOrder: 1, failureReason: null,
}
const bid = () => screen.getByLabelText<HTMLInputElement>('Bid for Sky Harper')
const changeBid = (value: string) => fireEvent.change(bid(), { target: { value } })
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

// At laptop width the success notice obscured the end of the dropped player's name.
it('retires success feedback when opening an edited drop without swallowing errors', async () => {
    const claim = { ...pending, dropPlayerId: 'drop', dropPlayerName: 'E2E Player004' }
    render(<FeedbackProvider>{show({ data: { ...summary, claims: [claim] } })}</FeedbackProvider>)
    act(() => {
        showAlert('Refresh failed', 'Check your connection.')
        // One message shows at a time, so this one waits behind the unread error.
        showSuccess('Claim Updated', 'Your claim processes Friday.')
    })
    await press('View E2E Player004 stats')
    expect(screen.getByText('Refresh failed')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByText('Refresh failed')).toBeNull())
    expect(screen.queryByText('Claim Updated')).toBeNull()
})

async function rejectBid() {
    const data = { ...summary, claims: [pending] }
    const refresh = vi.fn<NonNullable<Reading['refresh']>>().mockResolvedValue(true)
    const tree = render(show({ data, refresh }))
    const message = 'FAAB bid exceeds your available balance'
    post.mockReset().mockRejectedValueOnce(new Error(message))
    changeBid('101')
    await press('Save bid for Sky Harper')
    expect(screen.getByRole('alert').textContent).toBe(message)
    expect(refresh).not.toHaveBeenCalled()
    return { tree, data, refresh }
}

it.each(['succeeds', 'fails'])('clears the rejected bid when a valid bid saves and the read %s', async result => {
    const { tree, data, refresh } = await rejectBid()
    await press('Retry')
    expect(refresh).toHaveBeenCalledExactlyOnceWith(true)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(bid())
    expect([bid().value, bid().readOnly, isPwaUpdateHeld()]).toEqual(['101', false, true])
    expect(post).toHaveBeenCalledOnce()
    changeBid('27')
    post.mockResolvedValueOnce({})
    refresh.mockResolvedValueOnce(result === 'succeeds')
    await press('Save bid for Sky Harper')
    expect(post.mock.calls.map(([, body]) => body.bidAmount)).toEqual([101, 27])
    expect(refresh.mock.calls).toEqual([[true], [true]])
    if (result === 'fails') {
        tree.rerender(show({ data, refresh, error: new Error('Claims unavailable') }))
        expect(screen.getByRole('alert').textContent).toBe('Claims unavailable')
        expect([bid().value, isPwaUpdateHeld()]).toEqual(['27', false])
    } else {
        tree.rerender(show({ data: { ...summary, claims: [{ ...pending, bidAmount: 27 }] }, refresh }))
        expect(screen.getByText('Bid $27')).toBeTruthy()
        expect(screen.queryByRole('alert')).toBeNull()
    }
})

it('does not show a rejected bid to the next member', async () => {
    const { tree, data, refresh } = await rejectBid()
    tree.rerender(show({ data, refresh, memberId: 'other' }))
    expect(screen.queryByRole('alert')).toBeNull()
    tree.rerender(show({ data, refresh }))
    expect(screen.queryByRole('alert')).toBeNull()
})

it('keeps an unsent bid and its update hold through Roster until the saved bid changes', async () => {
    post.mockReset()
    const router = createMemoryRouter([{
        element: <KeptTabs />,
        children: [{ path: '/players', element: <Players /> }, { path: '/roster', element: 'Roster' }],
    }], { initialEntries: ['/players?section=waivers'] })
    const tabs = (bidAmount: number) => (
        <Waivers value={{ data: { ...summary, claims: [{ ...pending, bidAmount }] } }}>
            <RouterProvider router={router} useTransitions={false} />
        </Waivers>
    )
    const go = (path: string) => act(async () => { await router.navigate(path) })
    const tree = render(tabs(10))
    changeBid('27')
    expect(isPwaUpdateHeld()).toBe(true)
    const released = vi.fn()
    const observe = () => { if (!isPwaUpdateHeld()) released() }
    window.addEventListener('pancake-pwa-hold-change', observe)
    try {
        await go('/roster')
        expect(screen.getByText('Roster')).toBeTruthy()
        expect(isPwaUpdateHeld()).toBe(true)
        await go('/players')
        expect(screen.getByText('Bid $10')).toBeTruthy()
        expect([bid().value, isPwaUpdateHeld()]).toEqual(['27', true])
        expect(released).not.toHaveBeenCalled()
    } finally {
        window.removeEventListener('pancake-pwa-hold-change', observe)
    }
    tree.rerender(tabs(15))
    expect(bid().value).toBe('15')
    expect(isPwaUpdateHeld()).toBe(false)
    expect(post).not.toHaveBeenCalled()
})

it('discards an unsent bid when another member has the same saved amount and claim key', () => {
    const data = { ...summary, claims: [pending] }
    const tree = render(show({ data }))
    changeBid('27')
    expect(isPwaUpdateHeld()).toBe(true)
    tree.rerender(show({ data, memberId: 'other' }))
    expect([bid().value, isPwaUpdateHeld()]).toEqual(['10', false])
    tree.rerender(show({ data }))
    expect(bid().value).toBe('10')
})

it('keeps the returned draft on Keep claim and releases it when confirmed cancellation removes the claim', async () => {
    post.mockReset().mockResolvedValueOnce({})
    const refresh = vi.fn(async () => true)
    const panel = (active: boolean, claims = [pending]) => (
        <FeedbackProvider>
            <Activity mode={active ? 'visible' : 'hidden'}>
                {show({ data: { ...summary, claims }, refresh })}
            </Activity>
        </FeedbackProvider>
    )
    const tree = render(panel(true))
    changeBid('27')
    tree.rerender(panel(false))
    tree.rerender(panel(true))
    await press('Cancel claim for Sky Harper')
    await press('Keep claim')
    expect(post).not.toHaveBeenCalled()
    expect([bid().value, isPwaUpdateHeld()]).toEqual(['27', true])
    await press('Cancel claim for Sky Harper')
    await press('Cancel claim')
    expect(post).toHaveBeenCalledExactlyOnceWith(
        '/waivers/claims/claim/cancel', { memberId: 'member' }, { queueLeagueId: 'league' },
    )
    tree.rerender(panel(true, []))
    expect(screen.getByText(empty)).toBeTruthy()
    expect(isPwaUpdateHeld()).toBe(false)
})

// Reordering one claim locks the queue, but should not make unrelated controls flash.
it('dims only the moving claim and still blocks competing edits until its refresh finishes', async () => {
    const other = { ...pending, id: 'next', playerId: 'robin', playerName: 'Robin Fields', claimOrder: 2 }
    let complete!: (ok: boolean) => void
    const reading = new Promise<boolean>(resolve => { complete = resolve })
    post.mockReset().mockResolvedValueOnce({})
    render(show({ data: { ...summary, claims: [pending, other] }, refresh: () => reading }))
    const up = screen.getByLabelText<HTMLButtonElement>('Move Sky Harper claim up')
    const edit = screen.getByLabelText<HTMLButtonElement>('Edit claim and drop for Sky Harper')
    const initial = up.style.opacity
    await press('Move Robin Fields claim up')
    expect(up.disabled && edit.disabled && bid().readOnly).toBe(true)
    fireEvent.click(up)
    expect(post).toHaveBeenCalledTimes(1)
    expect(up.style.opacity).toBe(initial)
    expect(edit.style.opacity).toBe('1')
    expect(screen.getByLabelText('Move Robin Fields claim up').style.opacity).not.toBe(initial)
    await act(async () => complete(true))
    expect(screen.getByLabelText('Move Sky Harper claim up')).toBe(up)
    expect(up.disabled || edit.disabled || bid().readOnly).toBe(false)
})
