// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react'
import { createContext, useContext } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'
import { WaiversSection } from '@/components/waivers/WaiversSection'
import type { RosterView } from '@/lib/cache/view-types'
import { memberTransactionState } from '@/tests/helpers/fixtures'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'manager' } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league', waiver_mode: 'faab' } }),
}))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => useContext(Waivers) }))

type Reading = {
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
