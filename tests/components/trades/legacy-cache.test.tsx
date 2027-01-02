// @vitest-environment happy-dom
import { boundary } from '../../helpers/screen-view-boundary'
import { trade } from '../../helpers/fixtures'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'

const member = { id: 'member', role: 'manager', team_name: 'Comets' }
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/hooks/use-roster-hold-ready', () => ({ useRosterHoldReady: () => true }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: member, currentLeague: { id: 'league', status: 'active' }, memberships: [member], online: true,
}) }))

it('opens Trades with a pre-multi-team cache and only offers the current reply', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2026-08-28T12:00:00Z')
    vi.doUnmock('@/lib/navigation')
    const { default: Trades } = await import('@/components/screens/tabs/trades')
    const pending = trade({ status: 'pending', completedAt: null, recipientMemberId: member.id, proposerFaabAmount: 25 })
    // The v1 writer stored two sides, before participants and routed items existed.
    const old = { ...pending, participants: undefined, routedItems: undefined, isMultiTeam: undefined,
        proposerGives: [], recipientGives: [] }
    localStorage.setItem('pancake:trades:v1:league:member', JSON.stringify({ version: 1, savedAt: Date.now(), value: [old] }))
    boundary.read.mockResolvedValue({ context: { member, leagueId: 'league', memberId: member.id }, hasMore: false, nextCursor: null,
        trades: [{ ...pending, id: 'new', proposerTeamName: 'Owls', routedItems: [
            { kind: 'faab', amount: 25, fromMemberId: pending.proposerMemberId, toMemberId: member.id },
        ] }],
    })
    const page = render(<MemoryRouter initialEntries={['/trades']}><Trades /></MemoryRouter>)
    try {
        expect(page.queryByLabelText('Show details of trade with Team A')).toBeNull()
        await page.findByLabelText('Show details of trade with Owls')
        expect(page.queryByLabelText('Show details of trade with Team A')).toBeNull()
    } finally { page.unmount() }
})
