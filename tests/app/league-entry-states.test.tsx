// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { WebAppShell } from '@/components/navigation/WebTabShell'

const league = vi.hoisted(() => ({ currentLeague: null as { id: string; invite_code?: string } | null }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    currentLeague: league.currentLeague,
    current: league.currentLeague ? { id: 'member', leagues: league.currentLeague } : null,
    membershipStatus: league.currentLeague ? 'available' : 'empty',
}) }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('@/hooks/use-pending-trade-count', () => ({ usePendingTradeCount: () => 0 }))

afterEach(() => { league.currentLeague = null; vi.unstubAllGlobals() })

it('offers a mobile invite only when the current league has a usable code', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { share })
    const shell = () => <MemoryRouter><WebAppShell /></MemoryRouter>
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
    expect(share).toHaveBeenCalledExactlyOnceWith({ text: expect.stringContaining('TEST-INVITE') })
})
