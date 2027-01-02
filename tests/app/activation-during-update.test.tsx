// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { QuickAddModals } from '@/components/QuickAddModals'
import { FeedbackProvider } from '@/components/ui/feedback'
import { useQuickAdd } from '@/hooks/use-quick-add'
import { isPwaUpdateHeld } from '@/lib/pwa-update-guard'
import { rosterPlayer } from '../helpers/fixtures'

const api = vi.hoisted(() => ({ lock: vi.fn(), drop: vi.fn(), roster: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/roster-locks', () => ({ getRosterStatusChangeLockMessage: api.lock }))
vi.mock('@/lib/roster', () => ({ dropForResolution: api.drop, getRoster: api.roster }))
vi.mock('@/lib/session-cache-registry', async original => ({ ...await original<object>(), sessionOwner: () => 'account' }))
vi.mock('@/lib/cache/screen-cache', async original => ({ ...await original<object>(), readScreenView: async () => ({ roster: await api.roster(), taxiExitIds: [] }) }))

it('keeps a waiting update out of the gap between Drop approval, the lock check and activation', async () => {
    const reserve = rosterPlayer({ id: 'ir', is_on_ir: true })
    const active = rosterPlayer({ id: 'starter', players: { ...reserve.players, id: 'b', display_name: 'Player B' } })
    const lock = Promise.withResolvers<null>()
    const write = Promise.withResolvers<void>()
    api.lock.mockReturnValueOnce(lock.promise)
    api.drop.mockReturnValueOnce(write.promise)
    // Opening the dialog and approving Drop each read the roster before the write.
    api.roster.mockResolvedValueOnce([reserve, active]).mockResolvedValueOnce([reserve, active]).mockResolvedValue([{ ...reserve, is_on_ir: false }])
    const limits = { rosterSize: 1, irSlots: 1, taxiSlots: 0 }
    const openClaim = vi.fn()
    function Roster() {
        const quickAdd = useQuickAdd({ memberId: 'home', leagueId: 'league', limits, onChanged: vi.fn(), onClaimInstead: openClaim })
        return <>
            <button onClick={() => void quickAdd.handleClaim({ id: 'pickup', display_name: 'Player C' })}>Claim Player C</button>
            <QuickAddModals quickAdd={quickAdd} memberId="home" limits={limits} />
        </>
    }
    const view = render(<FeedbackProvider><Roster /></FeedbackProvider>)
    const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
    await click('Claim Player C')
    await click('Activate Player A')
    await click('Drop Player B')
    expect(isPwaUpdateHeld()).toBe(true)
    const released = vi.fn()
    const onChange = () => { if (!isPwaUpdateHeld()) released() }
    window.addEventListener('pancake-pwa-hold-change', onChange)
    try {
        await click('Drop')
        expect(api.lock).toHaveBeenCalledOnce()
        expect(api.drop).not.toHaveBeenCalled()
        expect(released).not.toHaveBeenCalled()
        await act(async () => { lock.resolve(null) })
        expect(api.drop).toHaveBeenCalledExactlyOnceWith('home', 'league', active, reserve)
        expect(released).not.toHaveBeenCalled()
        await act(async () => { write.resolve() })
        expect(openClaim).toHaveBeenCalledExactlyOnceWith({ id: 'pickup', display_name: 'Player C' })
        expect(released).toHaveBeenCalledOnce()
        expect(isPwaUpdateHeld()).toBe(false)
    } finally {
        window.removeEventListener('pancake-pwa-hold-change', onChange)
        view.unmount()
    }
})
