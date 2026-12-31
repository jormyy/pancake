// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePendingTradeCount } from '@/hooks/use-pending-trade-count'
import { clearScreenViews, saveScreenView, type ScreenScope } from '@/lib/cache/screen-cache'
import { setSessionOwner } from '@/lib/session-cache-registry'

const state = vi.hoisted(() => ({ owner: 'account', league: 'league', reads: vi.fn() }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ currentLeague: { id: state.league }, current: { id: 'member' } }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: state.owner ? { id: state.owner } : null }) }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: state.reads, rpc: state.reads } }))
let screen: RenderResult | undefined
let count = -1
const frames: number[] = []
const Probe = () => { count = usePendingTradeCount(); frames.push(count); return null }
const scope = (changes: Partial<ScreenScope> = {}): ScreenScope => ({ accountId: 'account', leagueId: 'league', memberId: 'member', screen: 'home', ...changes })
const save = (value: number, changes: Partial<ScreenScope> = {}) => saveScreenView(scope(changes), { context: { pendingIncomingCount: value } }, '1')
const mount = async () => { await act(async () => { screen = render(React.createElement(Probe)) }) }
beforeEach(() => { state.owner = 'account'; state.league = 'league'; setSessionOwner('account'); clearScreenViews(); frames.length = 0; vi.clearAllMocks() })
afterEach(async () => { await act(async () => screen?.unmount()); screen = undefined })

it('shows a saved server count in the first frame without a separate count read', async () => {
    save(3)
    await mount()
    expect(frames[0]).toBe(3)
    expect(state.reads).not.toHaveBeenCalled()
})

it('updates mounted badges when a refreshed view publishes the next count', async () => {
    save(3)
    await mount()
    await act(async () => save(7))
    expect(count).toBe(7)
})

it('uses the current league immediately when the selected league changes', async () => {
    save(3)
    save(5, { leagueId: 'other' })
    await mount()
    state.league = 'other'
    frames.length = 0
    await act(async () => screen!.rerender(React.createElement(Probe)))
    expect(frames).toEqual([5])
})

it('never displays another account count after an account switch', async () => {
    save(9)
    await mount()
    state.owner = 'next'
    await act(async () => { setSessionOwner('next'); screen!.rerender(React.createElement(Probe)) })
    expect(count).toBe(0)
    await act(async () => save(4, { accountId: 'next' }))
    expect(count).toBe(4)
})

it('clears a displayed count when the session caches clear', async () => {
    save(9)
    await mount()
    await act(async () => clearScreenViews())
    expect(count).toBe(0)
})

it('keeps the saved count through unrelated view publications and a remount', async () => {
    save(6)
    await mount()
    await act(async () => save(20, { leagueId: 'other' }))
    expect(count).toBe(6)
    await act(async () => screen!.unmount())
    await mount()
    expect(count).toBe(6)
})

it('shows zero when signed out even if another owner has cached views', async () => {
    save(8)
    state.owner = ''
    await mount()
    expect(count).toBe(0)
})

// Reply badges must expire together, including when another screen returns late.
it('ages out only the due replies and ignores an older screen arriving after a newer count', async () => {
    vi.useFakeTimers()
    try {
        const publish = (value: number, at: string) => saveScreenView(scope(), { context: {
            pendingIncomingCount: value, tradeCountAt: at, pendingIncomingExpiries: ['2027-01-08T13:00:00Z'],
        } }, '1')
        vi.setSystemTime(new Date('2027-01-08T12:59:59Z'))
        publish(2, '2027-01-08T12:59:59Z')
        await mount()
        await act(async () => { publish(4, '2027-01-08T12:59:00Z') })
        expect(count).toBe(2)
        await act(async () => save(0, { screen: 'lineup', params: { skipTradeCount: true } }))
        expect(count).toBe(2)
        await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
        expect(count).toBe(1)
    } finally { vi.useRealTimers() }
})

// The account may rejoin the league with a different team while earlier views are still saved.
it('never shows replies from a previous membership of this account', async () => {
    const previous = scope({ memberId: 'former' })
    saveScreenView(previous, { context: { memberId: 'former', pendingIncomingCount: 3 } }, '1')
    await mount()
    expect(frames[0]).toBe(0)
})
