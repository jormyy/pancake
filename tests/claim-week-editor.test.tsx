// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ClaimWeek } from '@/components/screens/modals/ClaimWeek'
import { loadClaimWeek } from '@/lib/claim-week/load'
import type { Preview } from '@/lib/claim-week/preview'
import { checkRosterHold } from '@/lib/waivers'
import { apiReadPost } from '@/lib/shared/api'

vi.mock('@/lib/claim-week/load', () => ({ loadClaimWeek: vi.fn(), serverTime: () => Date.parse('2026-12-28T18:00:00Z') }))
vi.mock('@/lib/shared/api', () => ({ apiReadPost: vi.fn() }))
vi.mock('@/lib/league-version', () => ({ subscribeLeagueVersion: () => () => {} }))
const props = { accountId: 'owner', leagueId: 'dynasty', seasonId: '2026-27', memberId: 'blazers', playerId: 'vega',
    destination: 'active' as const, dropId: 'reed', bid: '2', ready: true, epoch: 1, returnTarget: { current: null } }
const preview: Preview = { drop: 'Eli Reed', refreshAt: Date.parse('2026-12-29T08:00:00Z'), balance: 40,
    comparison: { fits: 1, uncertain: false, games: [{ date: '2026-12-31', result: { slot: 'G', moves: [] } }],
        losses: [{ date: '2027-01-01', slot: 'C', pin: 'start' }] } }
afterEach(() => { cleanup(); vi.resetAllMocks() })

// The approved claim preview is optional, scope-bound, and cannot make a failed check look safe.
it('reads only after opening and drops a late result after changing the drop or folding', async () => {
    const first = Promise.withResolvers<Preview>()
    const last = Promise.withResolvers<Preview>()
    const read = vi.mocked(loadClaimWeek).mockReturnValueOnce(first.promise).mockResolvedValueOnce({ ...preview, drop: 'Max Stone',
        comparison: { ...preview.comparison!, losses: [] } }).mockReturnValueOnce(last.promise)
    const ui = render(<ClaimWeek {...props} />)
    const button = ui.getByRole('button', { name: 'This week' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(read).not.toHaveBeenCalled()
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await act(async () => ui.rerender(<ClaimWeek {...props} dropId="stone" />))
    await act(async () => first.resolve(preview))
    expect(ui.getByRole('status').textContent).toContain('No starts at risk for Max Stone')
    ui.rerender(<ClaimWeek {...props} dropId="king" />)
    expect(ui.getByRole('status').textContent).not.toContain('Max Stone')
    fireEvent.click(button)
    await act(async () => last.resolve(preview))
    expect(ui.getByRole('status').textContent).toBe('')
    expect(ui.queryByText('1 start at risk for Eli Reed')).toBeNull()
})

it('speaks dates and positions, clears invalid bids and offline totals, and retries a failed return', async () => {
    vi.mocked(loadClaimWeek).mockResolvedValueOnce(preview).mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(preview)
    const ui = render(<ClaimWeek {...props} />)
    const button = ui.getByRole('button', { name: 'This week' })
    await act(async () => { fireEvent.click(button) })
    expect(ui.getByRole('status').textContent).toContain('Friday, January 1 at center (pinned)')
    expect(ui.getByText('Thursday, December 31. Open at guard')).toBeTruthy()
    ui.rerender(<ClaimWeek {...props} bid="41" />)
    expect(ui.getByRole('status').textContent).toBe('Bid exceeds available FAAB')
    ui.rerender(<ClaimWeek {...props} ready={false} />)
    expect(ui.getByRole('status').textContent).toBe('Unconfirmed')
    await act(async () => ui.rerender(<ClaimWeek {...props} epoch={2} />))
    await act(async () => { fireEvent.click(ui.getByRole('button', { name: 'Retry preview' })) })
    expect(ui.getByRole('status').textContent).toContain('1 start at risk for Eli Reed')
    expect(document.activeElement).toBe(button)
})

it('does not treat a missing trade hold check as a free roster spot', async () => {
    vi.mocked(apiReadPost).mockResolvedValueOnce({})
    await expect(checkRosterHold(props.memberId, { addPlayerId: props.playerId })).rejects.toThrow('Could not check roster holds.')
})

// The expanded game day should survive an unchanged focus check, but not a rejected check.
it('keeps the same day mounted while rechecking an unexpired preview', async () => {
    const next = Promise.withResolvers<Preview>()
    const read = vi.mocked(loadClaimWeek).mockResolvedValueOnce(preview).mockReturnValueOnce(next.promise)
    const ui = render(<ClaimWeek {...props} />)
    await act(async () => { fireEvent.click(ui.getByRole('button', { name: 'This week' })) })
    const day = ui.getByText('Thursday, December 31. Open at guard')
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(read).toHaveBeenCalledTimes(2)
    expect(day.isConnected).toBe(true)
    await act(async () => next.reject(new Error('Unavailable')))
    expect(day.isConnected).toBe(false)
    expect(ui.getByRole('button', { name: 'Retry preview' })).toBeTruthy()
})

it('reads once when returning fires both visible and focus', async () => {
    const next = Promise.withResolvers<Preview>()
    const read = vi.mocked(loadClaimWeek).mockResolvedValueOnce(preview).mockReturnValue(next.promise)
    const ui = render(<ClaimWeek {...props} />)
    await act(async () => { fireEvent.click(ui.getByRole('button', { name: 'This week' })) })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => next.resolve(preview))
})

