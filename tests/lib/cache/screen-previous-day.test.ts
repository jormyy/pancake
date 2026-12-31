// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useLeagues } from '@/hooks/use-leagues'
import { screenScope } from '@/lib/cache/screen-scope'
import { cachedScreenView, saveScreenView } from '@/lib/cache/screen-cache'
import { writePersistentCache } from '@/lib/persistent-cache'
import { sessionOwner, setSessionOwner } from '@/lib/session-cache-registry'

vi.mock('@/lib/league', () => ({ fetchUserLeagues: () => { throw new Error('Offline') } }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: sessionOwner() } }) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => false }))
vi.mock('@/lib/realtime', () => ({ subscribeToTableChanges: () => null, unsubscribeFromTableChanges: async () => {}, reportRealtimeCleanup() {} }))

afterEach(() => {
    setSessionOwner(null)
    localStorage.clear()
    vi.useRealTimers()
})

// Offline, an implicit Pacific date could admit yesterday's roster locks before the first membership reply.
it('uses each saved membership’s day on the first render and drops its timezone on an account switch', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-31T13:45:00Z'))
    setSessionOwner('owner')
    writePersistentCache('pancake:league-memberships:v1:owner', [
        { id: 'east', leagues: { id: 'summer', timezone: 'Australia/Adelaide' } },
        { id: 'west', leagues: { id: 'winter', timezone: 'America/Los_Angeles' } },
    ])
    const prior = screenScope('roster', 'summer', 'east', { date: '2026-12-31' })
    saveScreenView(prior, { lockedAssets: [{ assetId: 'guard', assetKind: 'player', sourceKind: 'claim' }] }, '30')
    const days = renderHook(() => {
        useLeagues()
        const roster = screenScope('roster', 'summer', 'east')
        return [roster.params?.date, screenScope('claim-editor', 'winter', 'west').params?.date, cachedScreenView(roster)?.value]
    })
    try {
        expect(days.result.current).toEqual(['2027-01-01', '2026-12-31', undefined])
        act(() => setSessionOwner('other'))
        days.rerender()
        expect(days.result.current).toEqual(['2026-12-31', '2026-12-31', undefined])
    } finally { days.unmount() }
})
