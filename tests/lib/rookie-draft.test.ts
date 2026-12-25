import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ from: vi.fn(), apiPost: vi.fn(), apiReadPost: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: mocks.from, removeChannel: vi.fn() } }))
vi.mock('@/lib/shared/api', () => ({ apiPost: mocks.apiPost, apiReadPost: mocks.apiReadPost }))
vi.mock('@/lib/realtime', () => ({ subscribeToTableChanges: vi.fn(), unsubscribeFromTableChanges: vi.fn() }))

import { validateRookieTimerSeconds } from '@/lib/draft-options'
import { getRookieStartWarning, startRookieDraft } from '@/lib/rookieDraft'

beforeEach(() => vi.clearAllMocks())

describe('rookie draft startup', () => {
    it('normalizes the real server draft type for room navigation', async () => {
        mocks.apiPost.mockResolvedValue({ draft: { id: 'annual', draft_type: 'snake' } })
        const result = await startRookieDraft('league', { timerSeconds: 600, rounds: 3 })
        expect(result.draft).toMatchObject({ id: 'annual', draftType: 'snake' })
    })

    it('reads rookie start warnings through apiReadPost', async () => {
        const warning = {
            code: null,
            openingNightCutoff: null,
            estimatedFinishAt: '2026-10-15T20:00:00Z',
            remainingPicks: 30,
            timerSeconds: 60,
        }
        mocks.apiReadPost.mockResolvedValue({ warning })
        await expect(getRookieStartWarning('league', { timerSeconds: 60, rounds: 3 })).resolves.toEqual(warning)
        expect(mocks.apiReadPost).toHaveBeenCalledExactlyOnceWith('/draft/rookie-start-warning', {
            leagueId: 'league',
            timerSeconds: 60,
            rounds: 3,
        })
        expect(mocks.apiPost).not.toHaveBeenCalled()
    })
})

describe('rookie timer range', () => {
    it.each([60, 604800])('accepts %s seconds', value => {
        expect(validateRookieTimerSeconds(value)).toBe(value)
    })
    it.each([5, 30, 59, 604801, 60.5, NaN])('rejects %s before a request', async value => {
        await expect(startRookieDraft('league', { timerSeconds: value })).rejects.toThrow('1 minute and 7 days')
        expect(mocks.apiPost).not.toHaveBeenCalled()
    })
})
