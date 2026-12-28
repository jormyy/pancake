import { beforeEach, expect, it, vi } from 'vitest'
import { claimResultDateLabel, submitWaiverClaim, editWaiverClaim } from '@/lib/waivers'
const mocks = vi.hoisted(() => ({ post: vi.fn(), read: vi.fn(), from: vi.fn() }))
vi.mock('@/lib/shared/api', () => ({ apiPost: mocks.post }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: mocks.from } }))
beforeEach(() => {
    vi.clearAllMocks()
    const query = { select: vi.fn(), eq: vi.fn(), single: mocks.read }
    query.select.mockReturnValue(query); query.eq.mockReturnValue(query)
    mocks.from.mockReturnValue(query)
    mocks.read.mockResolvedValue({ data: { to_ir: true }, error: null })
})
it('sends direct IR preference in the claim body', async () => {
    await submitWaiverClaim('member', 'league', 'player', undefined, { toIr: true })
    expect(mocks.post).toHaveBeenCalledWith('/waivers/claims', expect.objectContaining({ toIr: true, dropPlayerId: null }))
})
it('preserves stored IR preference when an older editor changes a bid or drop', async () => {
    await editWaiverClaim('claim', 'member', { dropPlayerId: null, bidAmount: 5 }, 'league')
    expect(mocks.read).not.toHaveBeenCalled()
    expect(mocks.post).toHaveBeenCalledExactlyOnceWith('/waivers/claims/claim/edit', { memberId: 'member', dropPlayerId: null, bidAmount: 5, claimOrder: null }, { queueLeagueId: 'league' })
})
it('honors an explicit changed IR preference without an extra read', async () => {
    await editWaiverClaim('claim', 'member', { dropPlayerId: null, toIr: false }, 'league')
    expect(mocks.read).not.toHaveBeenCalled()
    expect(mocks.post).toHaveBeenCalledWith('/waivers/claims/claim/edit', expect.objectContaining({ toIr: false }), { queueLeagueId: 'league' })
})
it('edits without depending on an obsolete preference read', async () => {
    mocks.read.mockResolvedValue({ data: null, error: new Error('offline') })
    await editWaiverClaim('claim', 'member', { dropPlayerId: null }, 'league')
    expect(mocks.read).not.toHaveBeenCalled()
    expect(mocks.post).toHaveBeenCalledOnce()
    expect(mocks.post.mock.calls[0][2]).toEqual({ queueLeagueId: 'league' })
})


it('keeps an omitted taxi destination and forwards only an explicit edit', async () => {
    await editWaiverClaim('claim', 'member', { dropPlayerId: null, bidAmount: 5 }, 'league')
    expect(mocks.post.mock.calls[0][1]).not.toHaveProperty('toTaxi')
    await editWaiverClaim('claim', 'member', { dropPlayerId: null, toTaxi: false }, 'league')
    expect(mocks.post.mock.calls[1][1]).toHaveProperty('toTaxi', false)
    expect(mocks.post.mock.calls[1][2]).toEqual({ queueLeagueId: 'league' })
})

it('classifies bid-only edits as leaving roster capacity alone and placement or drop edits as changing it', async () => {
    const { claimEditChangesRosterCapacity } = await import('@/lib/waivers')
    const claim = { dropPlayerId: 'drop', toIr: false, toTaxi: true }
    expect(claimEditChangesRosterCapacity(claim, { dropPlayerId: 'drop', bidAmount: 9 })).toBe(false)
    expect(claimEditChangesRosterCapacity(claim, { dropPlayerId: 'drop', bidAmount: 9, toTaxi: true, toIr: false })).toBe(false)
    expect(claimEditChangesRosterCapacity(claim, { dropPlayerId: 'drop', toTaxi: false })).toBe(true)
    expect(claimEditChangesRosterCapacity(claim, { dropPlayerId: 'drop', toIr: true })).toBe(true)
    expect(claimEditChangesRosterCapacity(claim, { dropPlayerId: null, bidAmount: 9 })).toBe(true)
})

it('shows result dates from processed_at, then process_date, and never submitted_at', () => {
    expect(claimResultDateLabel({ processedAt: '2026-12-06T20:00:00Z', processDate: '2026-12-07' }, 'America/Los_Angeles')).toBe('Dec 6')
    expect(claimResultDateLabel({ processedAt: null, processDate: '2026-12-07' }, 'America/Los_Angeles')).toBe('Dec 7')
    expect(claimResultDateLabel({ processedAt: 'not-a-date', processDate: '2026-12-07' }, 'America/Los_Angeles')).toBe('Dec 7')
})
