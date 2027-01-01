// @vitest-environment happy-dom
import React from 'react'
import { act, render, renderHook, type RenderResult, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LeagueInfo } from '@/types/app'
import { useCommissionerAdminActions } from '@/hooks/use-commissioner-admin-actions'
import { useCommissionerSettingsResource } from '@/hooks/use-commissioner-settings-resource'
import { useCommissionerSettingsController } from '@/hooks/use-commissioner-settings-controller'
import { useCommissionerOverrides } from '@/hooks/use-commissioner-overrides'

const mocks = vi.hoisted(() => ({
    advanceSeason: vi.fn(),
    confirmAction: vi.fn(),
    context: vi.fn(),
    back: vi.fn(),
    apiPost: vi.fn(),
    apiReadPost: vi.fn(),
    fetchUserLeagues: vi.fn(),
    getLeagueMembers: vi.fn(),
    getLeaguePlayoffCalendar: vi.fn(),
    getLineupSlots: vi.fn(),
    updateLeagueConfiguration: vi.fn(),
    adjustFaabBalance: vi.fn(),
    overrideWeeklyAddCount: vi.fn(),
    showAlert: vi.fn(),
    showSuccess: vi.fn(),
}))

vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({ back: mocks.back, canGoBack: () => true }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: mocks.context }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/lib/league', () => ({
    adjustFaabBalance: mocks.adjustFaabBalance,
    deleteLeague: vi.fn(),
    fetchUserLeagues: mocks.fetchUserLeagues,
    getLeagueMembers: mocks.getLeagueMembers,
    getLeaguePlayoffCalendar: mocks.getLeaguePlayoffCalendar,
    getLineupSlots: mocks.getLineupSlots,
    overrideWeeklyAddCount: mocks.overrideWeeklyAddCount,
    updateLeagueConfiguration: mocks.updateLeagueConfiguration,
}))
vi.mock('@/lib/shared/api', () => ({ apiPost: mocks.apiPost, apiReadPost: mocks.apiReadPost }))
vi.mock('@/lib/rookieDraft', () => ({ advanceSeason: mocks.advanceSeason }))
vi.mock('@/lib/shared/season', () => ({ invalidateSeasonCache: vi.fn() }))
vi.mock('@/lib/shared/week', () => ({ invalidateWeekNumberCache: vi.fn() }))
vi.mock('@/constants/tokens', () => ({ colors: { danger: '#f00', primaryDark: '#000' } }))
vi.mock('@/lib/alert', () => ({
    confirmAction: mocks.confirmAction,
    getErrorMessage: (error: unknown) => error instanceof Error ? error.message : String(error),
    showAlert: mocks.showAlert,
    showSuccess: mocks.showSuccess,
}))


const remoteLeagues = new Map<string, LeagueInfo>()
const league = (id: string, rosterSize = 20): LeagueInfo => {
const value: LeagueInfo = {
    id,
    name: `League ${id}`,
    invite_code: null,
    status: 'setup',
    commissioner_id: 'commissioner',
    auction_budget: 200,
    scoring_settings: { points: 1 },
    playoff_start_week: 20,
    roster_size: rosterSize,
    ir_slots: 2,
    taxi_slots: 0,
    weekly_add_limit: 0,
    waiver_mode: 'faab',
    faab_starting_budget: 100,
    trade_veto_mode: 'member_vote',
    trade_veto_window_hours: 24,
    trade_veto_threshold_percent: 50,
}
remoteLeagues.set(id, value)
return value
}

const deferred = <Value,>() => {
    let resolve!: (value: Value) => void
    const promise = new Promise<Value>((done) => { resolve = done })
    return { promise, resolve }
}

beforeEach(() => {
    vi.clearAllMocks()
    remoteLeagues.clear()
    mocks.fetchUserLeagues.mockImplementation(async () => [...remoteLeagues.values()].map(leagues => ({ role: 'commissioner', leagues })))
    mocks.getLeaguePlayoffCalendar.mockResolvedValue({ seasonYear: 2027, weeks: Array.from({ length: 26 }, (_, index) => index + 1) })
    mocks.getLeagueMembers.mockResolvedValue([{ id: 'member', team_name: 'Team' }])
    mocks.updateLeagueConfiguration.mockResolvedValue(undefined)
})

describe('commissioner settings resource', () => {
    it('retires the old calendar on Advance even before the membership refresh returns', async () => {
        const value = league('annual')
        value.status = 'playoffs'
        const membership = deferred<void>()
        const refresh = vi.fn(() => membership.promise)
        mocks.context.mockReturnValue({ currentLeague: value, isCommissioner: true, refresh })
        mocks.getLineupSlots.mockResolvedValue([])
        mocks.getLeaguePlayoffCalendar.mockResolvedValue({ seasonYear: 9463, weeks: [1, 2, 3], skippedWeeks: [1] })
        mocks.advanceSeason.mockResolvedValue({ newYear: 9464 })
        let latest!: ReturnType<typeof useCommissionerSettingsController>
        const Probe = () => { latest = useCommissionerSettingsController(); return null }
        let view!: RenderResult
        await act(async () => { view = render(React.createElement(Probe)) })
        try {
            expect(latest.draft.skippedWeeks).toEqual([1])
            const next = deferred<{ seasonYear: number; weeks: number[]; skippedWeeks: number[] }>()
            mocks.getLeaguePlayoffCalendar.mockReturnValue(next.promise)
            await act(async () => { await latest.lowerPriorityActions.find(action => action.id === 'advance-season')!.onClick() })
            let advanced!: Promise<void>
            await act(async () => { advanced = mocks.confirmAction.mock.calls[0][2]() })
            expect(mocks.advanceSeason).toHaveBeenCalledWith('annual')
            expect(latest.playoffCalendar).toBeNull()
            expect(latest.authorityReady).toBe(false)
            await act(async () => {
                value.status = 'offseason'
                membership.resolve()
                await advanced
                view.rerender(React.createElement(Probe))
                next.resolve({ seasonYear: 9464, weeks: [1, 2, 3], skippedWeeks: [] })
            })
            expect(latest.playoffCalendar?.seasonYear).toBe(9464)
            expect(latest.draft.skippedWeeks).toEqual([])
            await act(async () => latest.updateField('skippedWeeks', [...latest.draft.skippedWeeks ?? [], 2]))
            await act(async () => latest.save())
            expect(mocks.updateLeagueConfiguration).toHaveBeenCalledExactlyOnceWith('annual', { skipped_weeks: [2] }, null, 9464)
            expect(mocks.back).toHaveBeenCalledOnce()
        } finally {
            await act(async () => view.unmount())
        }
    })

    it('does not carry a dirty break or a pending completion through an external season change', async () => {
        const value = league('external')
        const old = deferred<void>()
        const onSaved = vi.fn()
        mocks.getLineupSlots.mockResolvedValue([])
        mocks.updateLeagueConfiguration.mockReturnValueOnce(old.promise)
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({ league: value, ownerId: 'user', isCommissioner: true, refresh: vi.fn(), onSaved })
            return null
        }
        let view!: RenderResult
        await act(async () => { view = render(React.createElement(Probe)) })
        try {
            await act(async () => latest.updateField('skippedWeeks', [3]))
            let pending!: Promise<void>
            await act(async () => { pending = latest.save() })
            expect(latest.saving).toBe(true)
            mocks.getLeaguePlayoffCalendar.mockResolvedValue({ seasonYear: 2028, weeks: [1, 2, 3], skippedWeeks: [] })
            activity.epoch++
            await act(async () => view.rerender(React.createElement(Probe)))
            expect(latest.playoffCalendar?.seasonYear).toBe(2028)
            expect(latest.draft.skippedWeeks).toEqual([])
            expect(latest.saving).toBe(false)
            await act(async () => { old.resolve(); await pending })
            expect(onSaved).not.toHaveBeenCalled()
            await act(async () => latest.save())
            expect(mocks.updateLeagueConfiguration).toHaveBeenCalledOnce()
            expect(onSaved).toHaveBeenCalledOnce()
        } finally {
            await act(async () => view.unmount())
        }
    })

    it('reloads the calendar instead of retrying a save rejected after rollover', async () => {
        const value = league('delayed')
        const onSaved = vi.fn()
        mocks.getLineupSlots.mockResolvedValue([])
        mocks.updateLeagueConfiguration.mockRejectedValueOnce({ code: 'PA014', message: 'The season changed.' })
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({ league: value, ownerId: 'user', isCommissioner: true, refresh: vi.fn(), onSaved })
            return null
        }
        let view!: RenderResult
        await act(async () => { view = render(React.createElement(Probe)) })
        try {
            await act(async () => latest.updateField('skippedWeeks', [2]))
            mocks.getLeaguePlayoffCalendar.mockResolvedValue({ seasonYear: 2028, weeks: [1, 2, 3], skippedWeeks: [3] })
            await act(async () => latest.save())
            expect(latest.playoffCalendar?.seasonYear).toBe(2028)
            expect(latest.draft.skippedWeeks).toEqual([3])
            expect(mocks.updateLeagueConfiguration).toHaveBeenCalledExactlyOnceWith('delayed', { skipped_weeks: [2] }, null, 2027)
            expect(mocks.showAlert).toHaveBeenCalledWith('Error', 'The season changed.')
            expect(onSaved).not.toHaveBeenCalled()
        } finally {
            await act(async () => view.unmount())
        }
    })

    it('shows fit limits before save and rechecks the server before writing', async () => {
        mocks.getLineupSlots.mockResolvedValue([])
        mocks.getLeaguePlayoffCalendar.mockResolvedValue({ seasonYear: 2027, weeks: Array.from({ length: 24 }, (_, index) => index + 1) })
        const value = league('fit')
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({ league: value, ownerId: 'user', isCommissioner: true, refresh: vi.fn(), onSaved: vi.fn() })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        await act(async () => { latest.updateField('playoffWeek', '24') })
        expect(latest.playoffFitStatus).toBe('does-not-fit')
        expect(latest.playoffFitMessage).toContain('Last available: week 24')
        await act(async () => { await latest.save() })
        expect(mocks.apiReadPost).not.toHaveBeenCalled()
        expect(mocks.apiPost).not.toHaveBeenCalled()
        expect(mocks.updateLeagueConfiguration).not.toHaveBeenCalled()
        await act(async () => { latest.updateField('playoffWeek', '23') })
        expect(latest.playoffFitStatus).toBe('fit')
        mocks.apiReadPost.mockResolvedValue({ status: 'does-not-fit', lastAvailableWeek: 23, requiredWeeks: 2, endWeek: 24 })
        await act(async () => { await latest.save() })
        expect(mocks.apiReadPost).toHaveBeenCalledWith('/league/playoff-fit', { leagueId: 'fit', start: 23, rounds: [1, 1] })
        expect(mocks.apiPost).not.toHaveBeenCalled()
        expect(mocks.updateLeagueConfiguration).not.toHaveBeenCalled()
        mocks.apiReadPost.mockResolvedValue({ status: 'fit', lastAvailableWeek: 24, requiredWeeks: 2, endWeek: 24 })
        await act(async () => { await latest.save() })
        expect(mocks.apiPost).not.toHaveBeenCalled()
        expect(mocks.updateLeagueConfiguration).toHaveBeenCalledOnce()
        await act(async () => { renderer.unmount() })
    })

    it.each([
        { teams: 4, start: 15, rounds: [1, 1] },
        { teams: 2, start: 16, rounds: [1] },
    ])('keeps a saved break out of the $teams-team playoffs after reopening settings', async ({ teams, start, rounds }) => {
        const value = league('break')
        value.playoff_start_week = 17
        value.playoff_entrants = teams
        value.playoff_round_lengths = rounds
        const calendar = { seasonYear: 2027, weeks: Array.from({ length: 24 }, (_, i) => i + 1) }
        mocks.getLeaguePlayoffCalendar.mockResolvedValue({ ...calendar, skippedWeeks: [] })
        mocks.getLeagueMembers.mockResolvedValue(Array.from({ length: teams }, (_, i) => ({ id: String(i), team_name: `Team ${i}` })))
        mocks.getLineupSlots.mockResolvedValue([])
        mocks.apiReadPost.mockResolvedValue({ status: 'fit' })
        const refresh = vi.fn(async () => undefined)
        const onSaved = vi.fn()
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({ league: value, ownerId: 'user', isCommissioner: true, refresh, onSaved })
            return null
        }
        let view!: RenderResult
        await act(async () => { view = render(React.createElement(Probe)) })
        await act(async () => latest.updateField('skippedWeeks', [16]))
        expect(latest.playoffFitStatus).toBe('fit')
        await act(async () => latest.save())
        expect(mocks.updateLeagueConfiguration).toHaveBeenCalledWith('break', { skipped_weeks: [16] }, null, 2027)
        await act(async () => view.unmount())

        mocks.getLeaguePlayoffCalendar.mockResolvedValue({ ...calendar, skippedWeeks: [16] })
        await act(async () => { view = render(React.createElement(Probe)) })
        try {
            await act(async () => {
                latest.updateField('auctionBudget', '225')
                latest.updateField('playoffWeek', String(start))
            })
            expect.soft(latest.playoffFitStatus).toBe('does-not-fit')
            expect.soft(latest.playoffFitMessage).toMatch(/start after skipped week 16/i)
            await act(async () => latest.save())
            expect(mocks.updateLeagueConfiguration).toHaveBeenCalledOnce()
            expect(mocks.apiReadPost).not.toHaveBeenCalled()
            expect(mocks.showAlert).toHaveBeenCalledWith('Invalid', latest.playoffFitMessage)
            expect(refresh).toHaveBeenCalledOnce()
            expect(onSaved).toHaveBeenCalledOnce()
            expect(latest.draft).toMatchObject({ auctionBudget: '225', playoffWeek: String(start), skippedWeeks: [16] })

            await act(async () => latest.updateField('playoffWeek', '18'))
            expect(latest.playoffFitStatus).toBe('fit')
            await act(async () => latest.save())
            expect(mocks.apiReadPost).toHaveBeenCalledWith('/league/playoff-fit', { leagueId: 'break', start: 18, rounds })
            expect(mocks.updateLeagueConfiguration).toHaveBeenLastCalledWith('break', {
                auction_budget: 225, playoff_start_week: 18, playoff_entrants: teams, playoff_round_lengths: rounds,
            }, null, 2027)
            expect(onSaved).toHaveBeenCalledTimes(2)
        } finally {
            await act(async () => view.unmount())
        }
    })

    it.each([
        { teams: 2, weeks: ['2'] },
        { teams: 3, weeks: ['1', '1'] },
    ])('shows the default playoff field and full window for $teams teams', async ({ teams, weeks }) => {
        mocks.getLineupSlots.mockResolvedValue([])
        mocks.getLeagueMembers.mockResolvedValue(Array.from({ length: teams }, (_, id) => ({ id: String(id), team_name: `Team ${id}` })))
        const value = league('small')
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({ league: value, ownerId: 'user', isCommissioner: true, refresh: vi.fn(), onSaved: vi.fn() })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        expect(latest.draft).toMatchObject({ playoffEntrants: String(teams), playoffRoundCount: String(weeks.length), playoffRoundWeeks: weeks })
        expect(mocks.updateLeagueConfiguration).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })

    it('keeps semifinal and final lengths when a tenth member needs a quarterfinal', async () => {
        mocks.getLineupSlots.mockResolvedValue([])
        mocks.getLeagueMembers.mockResolvedValue(Array.from({ length: 10 }, (_, index) => ({ id: String(index), team_name: `Team ${index}` })))
        const testLeague = { ...league('ten'), playoff_total_weeks: 5, playoff_round_weeks: [2, 3] }
        remoteLeagues.set('ten', testLeague)
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({ league: testLeague, ownerId: 'user', isCommissioner: true,
                refresh: vi.fn(), onSaved: vi.fn() })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        expect(latest.draft.playoffRoundWeeks).toEqual(['', '2', '3'])
        expect(latest.draft.playoffEntrants).toBe('6')
        expect(latest.playoffRoundsNeedReview).toBe(true)
        expect(mocks.updateLeagueConfiguration).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })

    it('shows a cold load failure and recovers through retry', async () => {
        mocks.getLineupSlots.mockRejectedValueOnce(new Error('Could not load slots')).mockResolvedValue([])
        const testLeague = league('cold-load')
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({
                league: testLeague, ownerId: 'user', isCommissioner: true,
                refresh: vi.fn(), onSaved: vi.fn(),
            })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        expect(latest.loadState).toBe('error')
        expect(latest.loadError).toBe('Could not load slots')
        await act(async () => { latest.retryLoad() })
        expect(latest.loadState).toBe('ready')
        expect(latest.loadError).toBeNull()
        expect(latest.draft.rosterSize).toBe('20')
        await act(async () => { renderer.unmount() })
    })

    it('ignores a stale settings load after the league changes', async () => {
        const first = deferred<never[]>()
        const second = deferred<never[]>()
        mocks.getLineupSlots.mockImplementation((leagueId: string) =>
            leagueId === 'a' ? first.promise : second.promise)
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = ({ value }: { value: LeagueInfo }) => {
            latest = useCommissionerSettingsResource({
                league: value,
                ownerId: 'user',
                isCommissioner: true,
                refresh: vi.fn(),
                onSaved: vi.fn(),
            })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe, { value: league('a', 18) })) })
        await act(async () => { renderer.rerender(React.createElement(Probe, { value: league('b', 24) })) })
        await act(async () => { second.resolve([]); await second.promise })
        expect(latest.draft.rosterSize).toBe('24')
        await act(async () => { first.resolve([]); await first.promise })
        expect(latest.draft.rosterSize).toBe('24')
        await act(async () => { renderer.unmount() })
    })

    it('persists only the edited settings and refreshes before closing', async () => {
        mocks.getLineupSlots.mockResolvedValue([])
        const refresh = vi.fn(async () => undefined)
        const onSaved = vi.fn()
        const testLeague = league('league')
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({
                league: testLeague,
                ownerId: 'user',
                isCommissioner: true,
                refresh,
                onSaved,
            })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)); await Promise.resolve() })
        await act(async () => { latest.updateField('rosterSize', '22') })
        await act(async () => { await latest.save() })
        expect(mocks.updateLeagueConfiguration).toHaveBeenCalledWith(
            'league',
            { roster_size: 22 },
            null,
            2027,
        )
        expect(refresh).toHaveBeenCalledOnce()
        expect(onSaved).toHaveBeenCalledOnce()
        await act(async () => { renderer.unmount() })
    })

    it('keeps a later IR edit open and saves just that edit after the roster save settles', async () => {
        const value = league('pending')
        const update = deferred<void>()
        mocks.getLineupSlots.mockResolvedValue([])
        mocks.updateLeagueConfiguration.mockReturnValueOnce(update.promise)
        const refresh = vi.fn(async () => undefined)
        const onSaved = vi.fn()
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({ league: value, ownerId: 'user', isCommissioner: true, refresh, onSaved })
            return null
        }
        let view!: RenderResult
        await act(async () => { view = render(React.createElement(Probe)) })
        try {
            await act(async () => latest.updateField('rosterSize', '22'))
            let pending!: Promise<void>
            await act(async () => { pending = latest.save() })
            expect(latest.saving).toBe(true)
            expect(mocks.updateLeagueConfiguration.mock.calls[0][1]).toEqual({ roster_size: 22 })
            await act(async () => latest.updateField('irSlots', '4'))
            await act(async () => { update.resolve(); await pending })
            expect(refresh).toHaveBeenCalledOnce()
            expect(onSaved).not.toHaveBeenCalled()
            expect(latest.saving).toBe(false)
            expect(latest.draft).toMatchObject({ rosterSize: '22', irSlots: '4' })
            await act(async () => latest.save())
            expect(mocks.updateLeagueConfiguration.mock.calls[1][1]).toEqual({ ir_slots: 4 })
            expect(onSaved).toHaveBeenCalledOnce()
        } finally {
            await act(async () => view.unmount())
        }
    })

    // Restoring the original limit during refresh is still an edit against the just-saved limit.
    it('keeps the editor open when the weekly add limit changes during refresh', async () => {
        const value = league('weekly')
        value.weekly_add_limit = 9
        const refreshed = deferred<void>()
        const refresh = vi.fn(() => refreshed.promise)
        mocks.context.mockReturnValue({ currentLeague: value, isCommissioner: true, refresh })
        mocks.getLineupSlots.mockResolvedValue([])
        const writes = mocks.updateLeagueConfiguration.mock.calls
        const submittedLimits = () => writes.map(([, settings]) => settings.weekly_add_limit)
        const { result, unmount } = renderHook(useCommissionerSettingsController)
        try {
            await waitFor(() => expect(result.current.authorityReady).toBe(true))
            await act(async () => result.current.updateField('weeklyAddLimit', '7'))
            let pending!: Promise<void>
            await act(async () => {
                pending = result.current.save()
            })
            expect(refresh).toHaveBeenCalledOnce()
            await act(async () => result.current.updateField('weeklyAddLimit', '9'))
            await act(async () => {
                refreshed.resolve()
                await pending
            })
            expect(mocks.back).not.toHaveBeenCalled()
            expect(result.current.draft.weeklyAddLimit).toBe('9')
            expect(submittedLimits()).toEqual([7])
            await act(async () => result.current.save())
            expect(submittedLimits()).toEqual([7, 9])
            expect(mocks.back).toHaveBeenCalledOnce()
        } finally {
            unmount()
        }
    })

    it('synchronously serializes saves and ignores completion after owner identity changes', async () => {
        mocks.getLineupSlots.mockResolvedValue([])
        const update = deferred<void>()
        mocks.updateLeagueConfiguration.mockReturnValue(update.promise)
        const refresh = vi.fn(async () => undefined)
        const onSaved = vi.fn()
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = ({ ownerId, value }: { ownerId: string; value: LeagueInfo }) => {
            latest = useCommissionerSettingsResource({
                league: value,
                ownerId,
                isCommissioner: true,
                refresh,
                onSaved,
            })
            return null
        }
        let renderer!: RenderResult
        await act(async () => {
            renderer = render(React.createElement(Probe, { ownerId: 'user-a', value: league('a') }))
            await Promise.resolve()
        })
        await act(async () => { latest.updateField('rosterSize', '22') })
        let first!: Promise<void>
        await act(async () => {
            first = latest.save()
            void latest.save()
            await Promise.resolve()
        })
        expect(mocks.updateLeagueConfiguration).toHaveBeenCalledOnce()

        await act(async () => {
            renderer.rerender(React.createElement(Probe, { ownerId: 'user-b', value: league('b') }))
        })
        expect(latest.saving).toBe(false)
        await act(async () => { update.resolve(); await first })
        expect(refresh).not.toHaveBeenCalled()
        expect(onSaved).not.toHaveBeenCalled()
        expect(latest.saving).toBe(false)
        await act(async () => { renderer.unmount() })
    })

    it('does not carry an unsaved draft to a different owner in the same league', async () => {
        mocks.getLineupSlots.mockResolvedValue([])
        const testLeague = league('shared', 20)
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = ({ ownerId }: { ownerId: string }) => {
            latest = useCommissionerSettingsResource({
                league: testLeague,
                ownerId,
                isCommissioner: true,
                refresh: vi.fn(),
                onSaved: vi.fn(),
            })
            return null
        }
        let renderer!: RenderResult
        await act(async () => {
            renderer = render(React.createElement(Probe, { ownerId: 'user-a' }))
            await Promise.resolve()
        })
        await act(async () => { latest.updateField('rosterSize', '99') })

        await act(async () => {
            renderer.rerender(React.createElement(Probe, { ownerId: 'user-b' }))
            await Promise.resolve()
        })

        expect(latest.draft.rosterSize).toBe('20')
        await act(async () => { renderer.unmount() })
    })
})

describe('commissioner admin actions', () => {
    it('does not offer server administrator tools to league commissioners', async () => {
        let latest!: ReturnType<typeof useCommissionerAdminActions>
        const Probe = () => {
            latest = useCommissionerAdminActions({ ownerId: 'user', league: league('league'), refresh: vi.fn(), onDeleted: vi.fn() })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        expect([...latest.lifecycle.actions, ...latest.lowerPriorityActions].map(({ id }) => id))
            .not.toEqual(expect.arrayContaining([expect.stringMatching(/^(sync-|process-waivers$)/)]))
        await act(async () => { renderer.unmount() })
    })

    it('exposes action progress while the canonical API request is in flight', async () => {
        const request = deferred<void>()
        mocks.apiPost.mockReturnValue(request.promise)
        const testLeague = league('league')
        let latest!: ReturnType<typeof useCommissionerAdminActions>
        const Probe = () => {
            latest = useCommissionerAdminActions({ ownerId: 'user', league: testLeague, refresh: vi.fn(), onDeleted: vi.fn() })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        const generateSchedule = latest.lifecycle.actions.find((action) => action.id === 'generate-schedule')
        expect(generateSchedule).toBeDefined()
        let pending: void | Promise<void> = undefined
        await act(async () => { pending = generateSchedule?.onClick(); await Promise.resolve() })
        expect(latest.seasonChanging).toBe(true)
        expect(mocks.apiPost).toHaveBeenCalledWith('/sync/matchups', { force: false, leagueId: 'league' })
        await act(async () => { request.resolve(); await pending })
        expect(latest.seasonChanging).toBe(false)
        await act(async () => { renderer.unmount() })
    })

    it('always scopes schedule generation to the active league', async () => {
        mocks.apiPost.mockResolvedValue(undefined)
        let latest!: ReturnType<typeof useCommissionerAdminActions>
        const Probe = () => {
            latest = useCommissionerAdminActions({ ownerId: 'user', league: league('league-a'), refresh: vi.fn(), onDeleted: vi.fn() })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        const generate = latest.lifecycle.actions.find((action) => action.id === 'generate-schedule')

        await act(async () => { await generate?.onClick() })

        expect(mocks.apiPost).toHaveBeenCalledWith('/sync/matchups', {
            force: false,
            leagueId: 'league-a',
        })
        await act(async () => { renderer.unmount() })
    })

    it('ignores admin completion after authenticated league ownership changes', async () => {
        const first = deferred<void>()
        mocks.apiPost.mockReturnValueOnce(first.promise).mockResolvedValueOnce(undefined)
        let latest!: ReturnType<typeof useCommissionerAdminActions>
        const Probe = ({ ownerId, leagueId }: { ownerId: string; leagueId: string }) => {
            latest = useCommissionerAdminActions({
                ownerId,
                league: league(leagueId),
                refresh: vi.fn(),
                onDeleted: vi.fn(),
            })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe, { ownerId: 'user-a', leagueId: 'a' })) })
        const oldAction = latest.lifecycle.actions.find((action) => action.id === 'generate-schedule')
        let oldRequest!: Promise<void>
        await act(async () => { oldRequest = oldAction?.onClick() as Promise<void>; await Promise.resolve() })

        await act(async () => {
            renderer.rerender(React.createElement(Probe, { ownerId: 'user-b', leagueId: 'b' }))
        })
        expect(latest.seasonChanging).toBe(false)
        const newAction = latest.lifecycle.actions.find((action) => action.id === 'generate-schedule')
        await act(async () => { await newAction?.onClick() })
        expect(mocks.showSuccess).toHaveBeenCalledTimes(1)

        await act(async () => { first.resolve(); await oldRequest })
        expect(mocks.showSuccess).toHaveBeenCalledTimes(1)
        expect(latest.seasonChanging).toBe(false)
        await act(async () => { renderer.unmount() })
    })
})

describe('commissioner overrides', () => {
    it('rejects partial and unsafe integer strings without mutating league state', async () => {
        let latest!: ReturnType<typeof useCommissionerOverrides>
        const Probe = () => {
            latest = useCommissionerOverrides('user', 'league', [{ id: 'member' }])
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })

        for (const malformed of ['12abc', '1.5', '9007199254740992']) {
            await act(async () => { latest.setOverrideFaab(malformed) })
            await act(async () => { await latest.handleFaabOverride() })
        }

        expect(mocks.adjustFaabBalance).not.toHaveBeenCalled()
        expect(mocks.showAlert).toHaveBeenCalledTimes(3)
        await act(async () => { renderer.unmount() })
    })

    it('accepts a full non-negative integer string', async () => {
        mocks.adjustFaabBalance.mockResolvedValue(undefined)
        let latest!: ReturnType<typeof useCommissionerOverrides>
        const Probe = () => {
            latest = useCommissionerOverrides('user', 'league', [{ id: 'member' }])
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        await act(async () => { latest.setOverrideFaab('12') })
        await act(async () => { await latest.handleFaabOverride() })

        expect(mocks.adjustFaabBalance).toHaveBeenCalledWith('league', 'member', 12)
        await act(async () => { renderer.unmount() })
    })

    it('does not clear new-owner override fields when an old mutation completes', async () => {
        const oldUpdate = deferred<void>()
        mocks.adjustFaabBalance.mockReturnValueOnce(oldUpdate.promise)
        let latest!: ReturnType<typeof useCommissionerOverrides>
        const Probe = ({ ownerId, leagueId }: { ownerId: string; leagueId: string }) => {
            latest = useCommissionerOverrides(ownerId, leagueId, [{ id: `member-${leagueId}` }])
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe, { ownerId: 'user-a', leagueId: 'a' })) })
        await act(async () => { latest.setOverrideFaab('12') })
        let pending!: Promise<unknown>
        await act(async () => { pending = latest.handleFaabOverride(); await Promise.resolve() })

        await act(async () => {
            renderer.rerender(React.createElement(Probe, { ownerId: 'user-b', leagueId: 'b' }))
            await Promise.resolve()
        })
        await act(async () => { latest.setOverrideFaab('9') })
        await act(async () => { oldUpdate.resolve(); await pending })

        expect(latest.overrideFaab).toBe('9')
        expect(latest.overrideFaabSaving).toBe(false)
        expect(mocks.showSuccess).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })
})


const activity = vi.hoisted(() => ({ active: true, epoch: 0 }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => { const gate = {
    canRead: () => activity.active, canAct: () => activity.active,
    capture: () => activity.epoch, isCurrent: (epoch: number) => activity.active && epoch === activity.epoch,
    markReady: () => {}, blockActions: () => {},
}; return { useDraftActivity: () => ({ ...gate, epoch: activity.epoch, ready: activity.active }) } })
beforeEach(() => { activity.active = true; activity.epoch = 0 })

it('defers settings reads and retry until the current view returns', async () => {
    activity.active = false
    const value = league('activity')
    let latest!: ReturnType<typeof useCommissionerSettingsResource>
    const Probe = () => { latest = useCommissionerSettingsResource({ league: value, ownerId: 'user',
        isCommissioner: true, refresh: vi.fn(), onSaved: vi.fn() }); return null }
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(Probe)) })
    await act(async () => latest.retryLoad())
    expect(mocks.getLineupSlots).not.toHaveBeenCalled()
    activity.active = true; activity.epoch += 1
    mocks.getLineupSlots.mockResolvedValue([])
    await act(async () => view.rerender(React.createElement(Probe)))
    expect(mocks.getLineupSlots).toHaveBeenCalledTimes(1)
    await act(async () => view.unmount())
})

it('keeps dirty settings across suspension and detects remote conflicts on return', async () => {
    const value = league('dirty')
    mocks.getLineupSlots.mockResolvedValue([])
    let latest!: ReturnType<typeof useCommissionerSettingsResource>
    const Probe = () => { latest = useCommissionerSettingsResource({ league: value, ownerId: 'user',
        isCommissioner: true, refresh: vi.fn(), onSaved: vi.fn() }); return null }
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(Probe)) })
    await act(async () => latest.updateField('rosterSize', '22'))
    activity.active = false; activity.epoch += 1
    await act(async () => view.rerender(React.createElement(Probe)))
    await act(async () => latest.save())
    expect(mocks.updateLeagueConfiguration).not.toHaveBeenCalled()
    expect(latest.draft.rosterSize).toBe('22')
    activity.active = true; activity.epoch += 1
    await act(async () => view.rerender(React.createElement(Probe)))
    expect(latest.draft.rosterSize).toBe('22')
    expect(latest.loadState).toBe('ready')
    activity.active = false; activity.epoch += 1
    await act(async () => view.rerender(React.createElement(Probe)))
    remoteLeagues.set('dirty', { ...value, roster_size: 24 })
    activity.active = true; activity.epoch += 1
    await act(async () => view.rerender(React.createElement(Probe)))
    expect(latest.draft.rosterSize).toBe('22')
    expect(latest.loadState).toBe('error')
    await act(async () => latest.save())
    expect(mocks.updateLeagueConfiguration).not.toHaveBeenCalled()
    await act(async () => view.unmount())
})

it('checks commissioner authority again before saving and accepts co-commissioners', async () => {
    const value = league('authority')
    mocks.getLineupSlots.mockResolvedValue([])
    mocks.fetchUserLeagues.mockResolvedValue([{ role: 'co_commissioner', leagues: value }])
    let latest!: ReturnType<typeof useCommissionerSettingsResource>
    const Probe = () => { latest = useCommissionerSettingsResource({ league: value, ownerId: 'user',
        isCommissioner: true, refresh: vi.fn(), onSaved: vi.fn() }); return null }
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(Probe)) })
    expect(latest.loadState).toBe('ready')
    await act(async () => latest.updateField('rosterSize', '22'))
    mocks.fetchUserLeagues.mockResolvedValue([{ role: 'member', leagues: value }])
    await act(async () => latest.save())
    expect(mocks.updateLeagueConfiguration).not.toHaveBeenCalled()
    expect(latest.loadState).toBe('unauthorized')
    await act(async () => view.unmount())
})


it('keeps the settled settings ready while an activity refresh waits', async () => {
    const value = league('refresh-frame')
    mocks.getLineupSlots.mockResolvedValue([])
    let latest!: ReturnType<typeof useCommissionerSettingsResource>
    const Probe = () => { latest = useCommissionerSettingsResource({ league: value, ownerId: 'user',
        isCommissioner: true, refresh: vi.fn(), onSaved: vi.fn() }); return null }
    let view!: RenderResult
    await act(async () => { view = render(React.createElement(Probe)) })
    const pending = deferred<[]>()
    mocks.getLineupSlots.mockReturnValue(pending.promise)
    activity.epoch += 1
    await act(async () => view.rerender(React.createElement(Probe)))
    expect(latest.loadState).toBe('ready')
    expect(latest.draft.rosterSize).toBe('20')
    await act(async () => { pending.resolve([]) })
    await act(async () => view.unmount())
})
