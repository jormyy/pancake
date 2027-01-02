// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { WebAppShell } from '@/components/navigation/WebTabShell'
import { KeptTabs } from '@/components/navigation/KeptTabs'
import LeagueScreen from '@/components/screens/tabs/league'

const league = vi.hoisted(() => ({
    currentLeague: null as { id: string; invite_code?: string } | null,
}))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        currentLeague: league.currentLeague,
        current: league.currentLeague ? { id: 'member', leagues: league.currentLeague } : null,
        membershipStatus: league.currentLeague ? 'available' : 'empty',
    }),
}))
vi.mock('@/lib/window-dimensions', () => ({
    useWindowDimensions: () => ({ width: 390, height: 844 }),
}))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/session-cache-registry', () => ({
    sessionOwner: () => 'user',
    sessionGeneration: () => 1,
    onSessionCachesCleared: vi.fn(),
}))
const read = vi.hoisted(() => vi.fn().mockResolvedValue({}))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: read }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({}) }))
vi.mock('@/hooks/use-league-screen-state', () => ({
    useLeagueScreenState: () => ({
        current: { id: 'member' },
        currentLeague: league.currentLeague,
        tab: 'results',
        isTabLoading: true,
    }),
}))

afterEach(() => {
    league.currentLeague = null
    vi.unstubAllGlobals()
})

it('offers a mobile invite only when the current league has a usable code', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { share })
    const shell = () => (
        <MemoryRouter>
            <WebAppShell />
        </MemoryRouter>
    )
    const view = render(shell())
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    const invite = () => screen.queryByRole('button', { name: 'Invite link' })
    expect(screen.getByRole('button', { name: 'League settings' })).toBeTruthy()
    const unavailableInvite = invite()
    if (unavailableInvite) {
        await act(async () => {
            fireEvent.click(unavailableInvite)
            await vi.dynamicImportSettled()
        })
    }
    expect(share).not.toHaveBeenCalled()
    expect(unavailableInvite).toBeNull()
    league.currentLeague = { id: 'league', invite_code: '   ' }
    view.rerender(shell())
    expect(invite()).toBeNull()
    expect(share).not.toHaveBeenCalled()
    league.currentLeague = { id: 'league', invite_code: 'TEST-INVITE' }
    view.rerender(shell())
    await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Invite link' }))
        await vi.dynamicImportSettled()
    })
    expect(share).toHaveBeenCalledExactlyOnceWith({ text: expect.stringMatching(/\bleague\b.*TEST-INVITE/i) })
})

it('abandons idle League reads on Roster and schedules fresh work on return', async () => {
    league.currentLeague = { id: 'league' }
    const idle = vi.fn<(run: () => void) => number>().mockReturnValue(1)
    vi.stubGlobal('requestIdleCallback', idle)
    vi.stubGlobal('cancelIdleCallback', vi.fn())
    render(
        <MemoryRouter initialEntries={['/league']}>
            <WebAppShell>
                <Routes>
                    <Route element={<KeptTabs />}>
                        <Route path="/league" element={<LeagueScreen />} />
                        <Route path="/roster" element={<h1>My roster</h1>} />
                    </Route>
                </Routes>
            </WebAppShell>
        </MemoryRouter>,
    )
    expect(idle).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('link', { name: 'Roster' }))
    expect(screen.getByRole('heading', { name: 'My roster' })).toBeTruthy()
    await act(async () => idle.mock.calls[0][0]())
    expect(read).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('link', { name: 'League' }))
    expect(idle).toHaveBeenCalledTimes(2)
    await act(async () => idle.mock.calls[1][0]())
    expect(read).toHaveBeenCalledWith(
        expect.objectContaining({
            screen: 'league',
            leagueId: 'league',
            memberId: 'member',
        }),
    )
})
