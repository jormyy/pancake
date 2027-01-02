// @vitest-environment happy-dom
import { act, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'
import { WebAppShell } from '@/components/navigation/WebTabShell'
import { LeagueProvider } from '@/contexts/league-context'
import CreateLeague from '@/components/screens/modals/create-league'
import JoinLeague from '@/components/screens/modals/join-league'

const api = vi.hoisted(() => ({ read: vi.fn(), create: vi.fn(), join: vi.fn() }))
vi.mock('@/lib/league', () => ({ fetchUserLeagues: api.read, createLeague: api.create, joinLeague: api.join }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/realtime', () => ({ subscribeToTableChanges: vi.fn(), unsubscribeFromTableChanges: vi.fn(), reportRealtimeCleanup: vi.fn() }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/hooks/use-league-change-stream', () => ({ useLeagueChangeStream: vi.fn() }))
vi.mock('@/hooks/use-member-claims-stream', () => ({ useMemberClaimsStream: vi.fn() }))

it.each(['Create', 'Join'])('%s makes the new league selectable without a remount or realtime event', async flow => {
    const first = { id: 'member', team_name: 'Owls', leagues: { id: 'first', name: 'First league' } }
    const second = { id: 'new', team_name: 'Comets', leagues: { id: 'second', name: 'Second league' } }
    api.read.mockResolvedValue([first])
    const creating = flow === 'Create'
    const save = creating ? api.create : api.join
    save.mockImplementationOnce(async () => {
        api.read.mockResolvedValue([first, second])
        return { invite_code: 'MAPLECITY2026001' }
    })
    const page = render(<MemoryRouter><LeagueProvider><WebAppShell>
        {creating ? <CreateLeague /> : <JoinLeague />}
    </WebAppShell></LeagueProvider></MemoryRouter>)
    try {
        await page.findByText('First league')
        fireEvent.change(page.getByLabelText(creating ? 'League name' : 'Invite code'), {
            target: { value: creating ? 'Second league' : 'MAPLECITY2026001' },
        })
        fireEvent.change(page.getByLabelText('Your team name'), { target: { value: 'Comets' } })
        await act(async () => { fireEvent.click(page.getByLabelText(`${flow} league`)) })
        expect(save).toHaveBeenCalledOnce()
        fireEvent.click(page.getByLabelText('Switch league'))
        fireEvent.click(page.getByLabelText('Switch to Second league'))
        expect(page.getByLabelText('Switch league').textContent).toContain('Second league')
    } finally { page.unmount() }
})

it('shows a league off screen under its new name when the list opens', async () => {
    const first = { id: 'member', team_name: 'Owls', leagues: { id: 'first', name: 'First league' } }
    const second = { id: 'other', team_name: 'Comets', leagues: { id: 'second', name: 'Second league' } }
    api.read.mockResolvedValue([first, second])
    const page = render(<MemoryRouter><LeagueProvider><WebAppShell><div /></WebAppShell></LeagueProvider></MemoryRouter>)
    try {
        await page.findByText('First league')
        api.read.mockResolvedValue([first, { ...second, leagues: { ...second.leagues, name: 'Renamed league' } }])
        await act(async () => { fireEvent.click(page.getByLabelText('Switch league')) })
        expect(page.getByLabelText('Switch to Renamed league')).toBeTruthy()
    } finally { page.unmount() }
})
