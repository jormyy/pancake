// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WaiversSection } from '@/components/waivers/WaiversSection'
import { cachedScreenView, readScreenView, saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { sessionOwner, setSessionOwner } from '@/lib/session-cache-registry'
import { editWaiverClaim } from '@/lib/waivers'
import { memberTransactionState } from '@/tests/helpers/fixtures'

const post = vi.hoisted(() => vi.fn())
vi.mock('@/lib/shared/api', () => ({ apiPost: post }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: sessionOwner() } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: { id: 'member' }, currentLeague: { id: 'league', waiver_mode: 'faab' },
}) }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({
    data: { session: { user: { id: sessionOwner() }, access_token: 'fixture' } },
}) } } }))
vi.mock('@/lib/league-version', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/league-version')>(),
    readLeagueVersion: async () => ({ version: '1', changes: [] }),
}))

const roster = (drop: string | null) => ({
    transactionState: memberTransactionState(), waiverPriority: 1,
    claims: [{ id: 'claim', playerId: 'sky', playerName: 'Sky', status: 'pending', processDate: '2099-01-02',
        bidAmount: 3, claimOrder: 1, dropPlayerId: drop, dropPlayerName: drop }],
})
const scope = () => screenScope('roster', 'league', 'member', { section: 'waivers' })
const edit = (dropPlayerId: string | null) => editWaiverClaim('claim', 'member', { dropPlayerId, bidAmount: 3 }, 'league')
function Path() { return <output>{useLocation().pathname}</output> }
const panel = (active: boolean) => <MemoryRouter><WaiversSection active={active} onFindPlayer={vi.fn()} /><Path /></MemoryRouter>
const read = vi.fn<typeof fetch>()

beforeEach(() => {
    setSessionOwner('manager')
    saveScreenView(scope(), roster('River'), '1')
    vi.stubGlobal('fetch', read.mockReset())
    post.mockReset()
})
afterEach(() => { setSessionOwner(null); vi.unstubAllGlobals() })

it('retires the previous link on confirmation, even when a pre-edit read arrives on return', async () => {
    const tree = render(panel(false))
    const old = Promise.withResolvers<Response>()
    const fresh = Promise.withResolvers<Response>()
    read.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
    const inflight = readScreenView(scope(), { force: true })
    await waitFor(() => expect(read).toHaveBeenCalledOnce())
    const reply = Promise.withResolvers<{ ok: true }>()
    post.mockReturnValueOnce(reply.promise)
    const saving = edit('Bay')
    expect(screen.getByLabelText('View River stats')).toBeTruthy()
    expect(cachedScreenView(scope())?.dirty).toBe(false)
    await act(async () => { reply.resolve({ ok: true }); await saving })
    tree.rerender(panel(true))
    expect(screen.queryByRole('button', { name: 'View River stats' })).toBeNull()
    await act(async () => old.resolve(Response.json(roster('River'))))
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: 'View River stats' })).toBeNull()
    await act(async () => { fresh.resolve(Response.json(roster('Bay'))); await inflight })
    fireEvent.click(screen.getByLabelText('View Bay stats'))
    expect(screen.getByText('/player/Bay')).toBeTruthy()
    expect(post).toHaveBeenCalledOnce()
})

it('keeps a cleared drop unavailable through read failure, then unlocks without resubmitting', async () => {
    const tree = render(panel(false))
    read.mockRejectedValueOnce(new Error('Read failed')).mockResolvedValueOnce(Response.json(roster(null)))
    post.mockResolvedValueOnce({ ok: true })
    await act(async () => { await edit(null) })
    tree.rerender(panel(true))
    expect(screen.queryByRole('button', { name: 'View River stats' })).toBeNull()
    fireEvent.click(await screen.findByText('Retry'))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.queryByLabelText('View River stats')).toBeNull()
    expect(screen.getByLabelText<HTMLInputElement>('Bid for Sky').readOnly).toBe(false)
    expect(post).toHaveBeenCalledOnce()
})

it('invalidates only the confirmed owner, never a rejected edit or an earlier session’s reply', async () => {
    const other = { ...scope(), memberId: 'other' }
    saveScreenView(other, roster('River'), '1')
    post.mockRejectedValueOnce(new Error('Rejected')).mockResolvedValueOnce({ ok: true })
    await expect(edit(null)).rejects.toThrow('Rejected')
    expect(cachedScreenView(scope())?.dirty).toBe(false)
    await edit(null)
    expect(cachedScreenView(other)?.dirty).toBe(false)
    expect(cachedScreenView(scope())?.dirty).toBe(true)
    const reply = Promise.withResolvers<{ ok: true }>()
    post.mockReturnValueOnce(reply.promise)
    const late = edit('Bay')
    setSessionOwner('next')
    saveScreenView(scope(), roster('River'), '1')
    reply.resolve({ ok: true })
    await late
    expect(cachedScreenView(scope())?.dirty).toBe(false)
    render(panel(false))
    expect(screen.getByLabelText('View River stats')).toBeTruthy()
})
