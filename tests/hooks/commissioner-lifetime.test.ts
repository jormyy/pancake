// @vitest-environment happy-dom
import React from 'react'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '../helpers/detached-render'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LeagueInfo } from '@/types/app'
import { useCommissionerSettingsResource } from '@/hooks/use-commissioner-settings-resource'
import { useCommissionerAdminActions } from '@/hooks/use-commissioner-admin-actions'
import { useCommissionerOverrides } from '@/hooks/use-commissioner-overrides'
import { setSessionOwner } from '@/lib/session-cache-registry'

const mocks = vi.hoisted(() => ({
    getLineupSlots: vi.fn(), getLeagueMembers: vi.fn(), getLeaguePlayoffCalendar: vi.fn(), fetchUserLeagues: vi.fn(),
    updateLeagueConfiguration: vi.fn(), deleteLeague: vi.fn(),
    adjustFaabBalance: vi.fn(), overrideWeeklyAddCount: vi.fn(), apiPost: vi.fn(), apiReadPost: vi.fn(),
    showAlert: vi.fn(), showSuccess: vi.fn(), confirmAction: vi.fn(),
    focused: true, visible: true, online: true,
}))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => mocks.focused }))
vi.mock('@/lib/league', () => ({
    fetchUserLeagues: mocks.fetchUserLeagues,
    getLineupSlots: mocks.getLineupSlots,
    getLeagueMembers: mocks.getLeagueMembers,
    getLeaguePlayoffCalendar: mocks.getLeaguePlayoffCalendar,
    updateLeagueConfiguration: mocks.updateLeagueConfiguration,
    deleteLeague: mocks.deleteLeague,
    adjustFaabBalance: mocks.adjustFaabBalance,
    overrideWeeklyAddCount: mocks.overrideWeeklyAddCount,
}))
vi.mock('@/lib/shared/api', () => ({ apiPost: mocks.apiPost, apiReadPost: mocks.apiReadPost }))
vi.mock('@/lib/rookieDraft', () => ({ advanceSeason: vi.fn() }))
vi.mock('@/lib/shared/season', () => ({ invalidateSeasonCache: vi.fn() }))
vi.mock('@/lib/shared/week', () => ({ invalidateWeekNumberCache: vi.fn() }))
vi.mock('@/constants/tokens', () => ({ colors: { danger: '#f00', primaryDark: '#000' } }))
vi.mock('@/lib/alert', () => ({
    showAlert: mocks.showAlert, showSuccess: mocks.showSuccess, confirmAction: mocks.confirmAction,
}))

const fixture: LeagueInfo = {
    id: 'league-a', name: 'Synthetic league', invite_code: null, status: 'setup',
    commissioner_id: 'user-a', auction_budget: 200, scoring_settings: { points: 1 },
    playoff_start_week: 20, roster_size: 20, ir_slots: 2, taxi_slots: 0,
    weekly_add_limit: 0, waiver_mode: 'faab', faab_starting_budget: 100,
    trade_veto_mode: 'member_vote', trade_veto_window_hours: 24, trade_veto_threshold_percent: 50,
}
const deferred = () => {
    let resolve!: () => void
    let reject!: (error: Error) => void
    const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
}

beforeEach(() => {
    vi.resetAllMocks()
    setSessionOwner('user-a')
    mocks.focused = true
    mocks.visible = true
    mocks.online = true
    const page = new EventTarget()
    Object.defineProperty(page, 'visibilityState', { get: () => mocks.visible ? 'visible' : 'hidden' })
    vi.stubGlobal('document', page)
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('navigator', { get onLine() { return mocks.online } })
    mocks.fetchUserLeagues.mockResolvedValue([{ id: 'member-a', role: 'commissioner', leagues: fixture }])
    mocks.getLineupSlots.mockResolvedValue([])
    mocks.getLeagueMembers.mockResolvedValue([{ id: 'member-a', team_name: 'Synthetic team' }])
    mocks.getLeaguePlayoffCalendar.mockResolvedValue({ seasonYear: 2027, weeks: [20, 21, 22] })
    mocks.updateLeagueConfiguration.mockResolvedValue(undefined)
})
afterEach(() => { vi.unstubAllGlobals() })

describe('originating screen lifetime', () => {
    it.each(['update', 'refresh'] as const)('does not close a new screen after unmount during %s', async (phase) => {
        const update = deferred()
        const refreshResult = deferred()
        const refreshEntered = deferred()
        mocks.updateLeagueConfiguration.mockReturnValue(update.promise)
        const refresh = vi.fn(() => {
            refreshEntered.resolve()
            return refreshResult.promise
        })
        const onSaved = vi.fn()
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({ league: fixture, ownerId: 'user-a',
                isCommissioner: true, refresh, onSaved })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        expect(latest.loadState).toBe('ready')
        expect(latest.authorityReady).toBe(true)
        await act(async () => { latest.updateField('rosterSize', '22') })
        let pending!: Promise<void>
        await act(async () => { pending = latest.save() })
        expect(mocks.updateLeagueConfiguration).toHaveBeenCalledWith('league-a', { roster_size: 22 }, null, 2027)
        if (phase === 'refresh') {
            await act(async () => { update.resolve(); await refreshEntered.promise })
            expect(refresh).toHaveBeenCalledOnce()
        }
        await act(async () => { renderer.unmount() })
        await act(async () => {
            update.resolve()
            refreshResult.resolve()
            await pending
        })
        expect(refresh).toHaveBeenCalledTimes(phase === 'refresh' ? 1 : 0)
        expect(onSaved).not.toHaveBeenCalled()
        expect(mocks.showAlert).not.toHaveBeenCalled()
    })

    it('keeps an authorized mounted save working', async () => {
        const refresh = vi.fn(async () => undefined)
        const onSaved = vi.fn()
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({ league: fixture, ownerId: 'user-a',
                isCommissioner: true, refresh, onSaved })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        expect(latest.authorityReady).toBe(true)
        await act(async () => { latest.updateField('rosterSize', '22') })
        await act(async () => { await latest.save() })
        expect(mocks.updateLeagueConfiguration).toHaveBeenCalledWith('league-a', { roster_size: 22 }, null, 2027)
        expect(refresh).toHaveBeenCalledOnce()
        expect(onSaved).toHaveBeenCalledOnce()
        expect(mocks.fetchUserLeagues).toHaveBeenCalledTimes(2)
        await act(async () => { renderer.unmount() })
    })

    it.each(['hidden', 'offline', 'unfocused'] as const)('keeps the real activity gate closed while %s', async state => {
        mocks.visible = state !== 'hidden'
        mocks.online = state !== 'offline'
        mocks.focused = state !== 'unfocused'
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({ league: fixture, ownerId: 'user-a',
                isCommissioner: true, refresh: vi.fn(), onSaved: vi.fn() })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        await act(async () => { await latest.save() })
        expect(latest.authorityReady).toBe(false)
        expect(mocks.fetchUserLeagues).not.toHaveBeenCalled()
        expect(mocks.updateLeagueConfiguration).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })

    it('refuses a save after fresh commissioner membership is removed', async () => {
        const onSaved = vi.fn()
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({ league: fixture, ownerId: 'user-a',
                isCommissioner: true, refresh: vi.fn(), onSaved })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        expect(latest.authorityReady).toBe(true)
        await act(async () => { latest.updateField('rosterSize', '22') })
        mocks.fetchUserLeagues.mockResolvedValue([])
        await act(async () => { await latest.save() })
        expect(latest.loadState).toBe('unauthorized')
        expect(mocks.updateLeagueConfiguration).not.toHaveBeenCalled()
        expect(onSaved).not.toHaveBeenCalled()
        await act(async () => { renderer.unmount() })
    })

    it('says a save failed after unmount', async () => {
        const response = deferred()
        mocks.updateLeagueConfiguration.mockReturnValue(response.promise)
        const refresh = vi.fn(async () => undefined)
        const onSaved = vi.fn()
        let latest!: ReturnType<typeof useCommissionerSettingsResource>
        const Probe = () => {
            latest = useCommissionerSettingsResource({ league: fixture, ownerId: 'user-a',
                isCommissioner: true, refresh, onSaved })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        await act(async () => { latest.updateField('rosterSize', '22') })
        let pending!: Promise<void>
        await act(async () => { pending = latest.save() })
        expect(mocks.updateLeagueConfiguration).toHaveBeenCalledOnce()
        await act(async () => { renderer.unmount() })
        await act(async () => { response.reject(new Error('Synthetic failure')); await pending })
        expect(refresh).not.toHaveBeenCalled()
        expect(onSaved).not.toHaveBeenCalled()
        expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith('Could not save league settings', 'Synthetic failure')
    })

    it.each(['success', 'error'] as const)('reports only an admin error after unmount: %s', async (outcome) => {
        const response = deferred()
        mocks.apiPost.mockReturnValue(response.promise)
        let latest!: ReturnType<typeof useCommissionerAdminActions>
        const Probe = () => {
            latest = useCommissionerAdminActions({ league: fixture, ownerId: 'user-a',
                refresh: vi.fn(async () => undefined), onDeleted: vi.fn() })
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        const action = latest.lifecycle.actions.find((item) => item.id === 'generate-schedule')
        expect(action).toBeDefined()
        let pending!: void | Promise<void>
        await act(async () => { pending = action!.onClick() })
        expect(mocks.apiPost).toHaveBeenCalledWith('/sync/matchups', { force: false, leagueId: 'league-a' })
        await act(async () => { renderer.unmount() })
        await act(async () => {
            if (outcome === 'success') response.resolve()
            else response.reject(new Error('Synthetic failure'))
            await pending
        })
        expect(mocks.showSuccess).not.toHaveBeenCalled()
        if (outcome === 'success') expect(mocks.showAlert).not.toHaveBeenCalled()
        else expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith('Could not generate the schedule', 'Synthetic failure')
    })

    it('sends a commissioner change once after a double tap, and checks access once for a question', async () => {
        let latest!: ReturnType<typeof useCommissionerOverrides>
        let admin!: ReturnType<typeof useCommissionerAdminActions>
        let settings!: ReturnType<typeof useCommissionerSettingsResource>
        const members = [{ id: 'member-a' }]
        const Probe = () => {
            settings = useCommissionerSettingsResource({ league: fixture, ownerId: 'user-a', isCommissioner: true, refresh: vi.fn(async () => undefined), onSaved: vi.fn() })
            latest = useCommissionerOverrides('user-a', 'league-a', members, settings.revalidateAuthority)
            admin = useCommissionerAdminActions({ league: fixture, ownerId: 'user-a', refresh: vi.fn(async () => undefined), onDeleted: vi.fn(), authorize: settings.revalidateAuthority })
            return null
        }
        const renderer = await act(async () => renderDetached(React.createElement(Probe)))
        try {
            await act(async () => latest.setOverrideFaab('12'))
            const { handleFaabOverride } = latest
            await act(async () => { await Promise.all([handleFaabOverride(), handleFaabOverride()]) })
            expect(mocks.adjustFaabBalance).toHaveBeenCalledOnce()
            const generate = admin.lifecycle.actions.find(item => item.id === 'generate-schedule')!.onClick
            await act(async () => { await Promise.all([generate(), generate()]) })
            expect(mocks.apiPost).toHaveBeenCalledOnce()
            const answers = await act(async () => Promise.all([settings.revalidateAuthority(), settings.revalidateAuthority()]))
            expect(answers).toEqual([true, false])
        } finally { renderer.unmount() }
    })

    it('keeps the next team’s draft when a previous balance write finishes', async () => {
        const response = deferred()
        mocks.adjustFaabBalance.mockReturnValue(response.promise)
        const members = [{ id: 'member-a' }, { id: 'member-b' }]
        let latest!: ReturnType<typeof useCommissionerOverrides>
        const Probe = () => { latest = useCommissionerOverrides('user-a', 'league-a', members); return null }
        const renderer = renderDetached(React.createElement(Probe))
        try {
            await act(async () => latest.setOverrideFaab('12'))
            let pending!: Promise<void>
            await act(async () => { pending = latest.handleFaabOverride() })
            expect(mocks.adjustFaabBalance).toHaveBeenCalledExactlyOnceWith('league-a', 'member-a', 12)
            await act(async () => { latest.setOverrideMemberId('member-b'); latest.setOverrideFaab('12') })
            await act(async () => { response.resolve(); await pending })
            expect(latest.overrideFaab).toBe('12')
            expect(latest.overrideFaabSaving).toBe(false)
            await act(async () => latest.handleFaabOverride())
            expect(mocks.adjustFaabBalance).toHaveBeenLastCalledWith('league-a', 'member-b', 12)
            expect(latest.overrideFaab).toBe('')
        } finally { renderer.unmount() }
    })

    it.each(['success', 'error'] as const)('reports only an override error after unmount: %s', async (outcome) => {
        const response = deferred()
        mocks.adjustFaabBalance.mockReturnValue(response.promise)
        let latest!: ReturnType<typeof useCommissionerOverrides>
        const members = [{ id: 'member-a' }]
        const Probe = () => {
            latest = useCommissionerOverrides('user-a', 'league-a', members)
            return null
        }
        let renderer!: RenderResult
        await act(async () => { renderer = renderDetached(React.createElement(Probe)) })
        await act(async () => { latest.setOverrideFaab('12') })
        let pending!: Promise<unknown>
        await act(async () => { pending = latest.handleFaabOverride() })
        expect(mocks.adjustFaabBalance).toHaveBeenCalledWith('league-a', 'member-a', 12)
        await act(async () => { renderer.unmount() })
        await act(async () => {
            if (outcome === 'success') response.resolve()
            else response.reject(new Error('Synthetic failure'))
            await pending
        })
        expect(mocks.showSuccess).not.toHaveBeenCalled()
        if (outcome === 'success') expect(mocks.showAlert).not.toHaveBeenCalled()
        else expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith('Could not save the override', 'Synthetic failure')
    })
})

it.each(['2026-10-23', '2026-10-24', null])('hides schedule reset when the first week is started or unknown: %s', async scheduleStart => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-24T18:00:00Z'))
    let latest!: ReturnType<typeof useCommissionerAdminActions>
    const Probe = () => { latest = useCommissionerAdminActions({ league: { ...fixture, status: 'active' }, ownerId: 'user-a', refresh: vi.fn(), onDeleted: vi.fn(), scheduleStart }); return null }
    let screen!: RenderResult
    try {
        await act(async () => { screen = renderDetached(React.createElement(Probe)) })
        expect([...latest.lifecycle.actions, ...latest.lowerPriorityActions].some(action => action.id === 'reset-schedule')).toBe(false)
    } finally { await act(async () => screen.unmount()); vi.useRealTimers() }
})

it('explains that reset rebuilds the schedule for every current member', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-24T18:00:00Z'))
    let latest!: ReturnType<typeof useCommissionerAdminActions>
    const Probe = () => { latest = useCommissionerAdminActions({ league: fixture, ownerId: 'user-a', refresh: vi.fn(), onDeleted: vi.fn(), scheduleStart: '2026-10-25' }); return null }
    let screen!: RenderResult
    try {
        await act(async () => { screen = renderDetached(React.createElement(Probe)) })
        await act(async () => latest.lifecycle.actions.find(action => action.id === 'reset-schedule')!.onClick())
        expect(mocks.confirmAction.mock.calls[0][1]).toContain('every current member')
    } finally { await act(async () => screen.unmount()); vi.useRealTimers() }
})

it('shows the schedule conflict from the server without a success notice', async () => {
    mocks.apiPost.mockRejectedValue(new Error('The regular season has started. The schedule cannot be rebuilt.'))
    let latest!: ReturnType<typeof useCommissionerAdminActions>
    const Probe = () => { latest = useCommissionerAdminActions({ league: fixture, ownerId: 'user-a', refresh: vi.fn(), onDeleted: vi.fn() }); return null }
    let screen!: RenderResult
    try {
        await act(async () => { screen = renderDetached(React.createElement(Probe)) })
        await act(async () => latest.lifecycle.actions.find(action => action.id === 'generate-schedule')!.onClick())
        expect(mocks.showAlert).toHaveBeenCalledWith('Error', 'The regular season has started. The schedule cannot be rebuilt.')
        expect(mocks.showSuccess).not.toHaveBeenCalled()
    } finally { await act(async () => screen.unmount()) }
})

it.each(['2026-10-25', '2026-10-24', null])('reports a skipped schedule without claiming success: %s', async scheduleStart => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-24T18:00:00Z'))
    mocks.apiPost.mockResolvedValue({ ok: true, skipped: true })
    let latest!: ReturnType<typeof useCommissionerAdminActions>
    const Probe = () => { latest = useCommissionerAdminActions({ league: fixture, ownerId: 'user-a', refresh: vi.fn(), onDeleted: vi.fn(), scheduleStart }); return null }
    let screen!: RenderResult
    try {
        await act(async () => { screen = renderDetached(React.createElement(Probe)) })
        await act(async () => latest.lifecycle.actions.find(action => action.id === 'generate-schedule')!.onClick())
        expect(mocks.showSuccess).not.toHaveBeenCalled()
        expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith('Schedule already exists', 'A schedule already exists.' + (scheduleStart === '2026-10-25' ? ' Use Reset & Regenerate Schedule to rebuild it.' : ''), 'info')
    } finally { await act(async () => screen.unmount()); vi.useRealTimers() }
})
