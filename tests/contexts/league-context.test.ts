// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LeagueProvider, useLeagueContext } from '@/contexts/league-context'
import { feedbackBridge } from '@/components/ui/feedback'
import type { LeagueMembership } from '@/types/app'

const mocks = vi.hoisted(() => ({
    userId: 'user-a' as string | null,
    memberships: [] as LeagueMembership[],
    loading: false,
    error: null as Error | null,
    cache: new Map<string, unknown>(),
}))

vi.mock('@/hooks/use-member-claims-stream', () => ({ useMemberClaimsStream: vi.fn() }))
vi.mock('@/hooks/use-league-change-stream', () => ({ useLeagueChangeStream: vi.fn() }))
vi.mock('@/hooks/use-auth', () => ({
    useAuth: () => ({ user: mocks.userId ? { id: mocks.userId } : null }),
}))
vi.mock('@/hooks/use-leagues', () => ({
    useLeagues: () => ({
        memberships: mocks.memberships,
        loading: mocks.loading,
        error: mocks.error,
        membershipValidated: !mocks.loading && !mocks.error,
        refresh: vi.fn(),
    }),
}))
vi.mock('@/lib/persistent-cache', () => ({
    readPersistentCache: vi.fn((key: string) => mocks.cache.get(key) ?? null),
    writePersistentCache: vi.fn((key: string, value: unknown) => { mocks.cache.set(key, value) }),
    removePersistentCache: vi.fn((key: string) => { mocks.cache.delete(key) }),
}))


const selectionKey = (userId: string) => `pancake:selected-league:v1:${userId}`

function membership(id: string, leagueId = `league-${id}`): LeagueMembership {
    return {
        id,
        role: 'manager',
        team_name: `Team ${id}`,
        leagues: {
            id: leagueId,
            name: `League ${id}`,
            invite_code: null,
            status: 'active',
            commissioner_id: 'commissioner',
            auction_budget: 200,
            scoring_settings: {},
            playoff_start_week: 20,
            roster_size: 20,
            ir_slots: 2,
            taxi_slots: 2,
        },
    }
}

type Snapshot = ReturnType<typeof useLeagueContext>

describe('LeagueProvider selection ownership', () => {
    let latest!: Snapshot

    function Probe() {
        latest = useLeagueContext()
        return null
    }

    function tree() {
        return React.createElement(LeagueProvider, null, React.createElement(Probe))
    }

    beforeEach(() => {
        mocks.userId = 'user-a'
        mocks.memberships = []
        mocks.loading = false
        mocks.error = null
        mocks.cache.clear()
    })

    it('forgets messages when the league changes, by choice or by losing it', async () => {
        const first = membership('member-a1')
        const second = membership('member-a2')
        mocks.memberships = [first, second]
        const clear = vi.fn()
        feedbackBridge.api = { clear } as unknown as typeof feedbackBridge.api
        let renderer!: RenderResult
        await act(async () => { renderer = render(tree()) })
        act(() => latest.setCurrent(first))
        expect(clear).not.toHaveBeenCalled()
        act(() => latest.setCurrent(second))
        expect(clear).toHaveBeenCalledTimes(1)
        mocks.memberships = [first]
        await act(async () => { renderer.rerender(tree()) })
        expect(clear).toHaveBeenCalledTimes(2)
        feedbackBridge.api = null
    })

    it('restores a selected league after the provider remounts', async () => {
        const first = membership('member-a1')
        const selected = membership('member-a2')
        mocks.memberships = [first, selected]
        let renderer!: RenderResult
        await act(async () => { renderer = render(tree()) })

        // An unsent trade belongs to the league it was built in.
        sessionStorage.setItem('pancake:trade-composer-draft', '{}')
        await act(async () => { latest.setCurrent(selected) })
        expect(latest.current?.id).toBe(selected.id)
        expect(sessionStorage.getItem('pancake:trade-composer-draft')).toBeNull()
        await act(async () => { renderer.unmount() })
        await act(async () => { renderer = render(tree()) })

        expect(latest.current?.id).toBe(selected.id)
        await act(async () => { renderer.unmount() })
    })

    it('waits for deferred memberships before validating the stored selection', async () => {
        const first = membership('member-a1')
        const selected = membership('member-a2')
        mocks.cache.set(selectionKey('user-a'), selected.id)
        mocks.loading = true
        let renderer!: RenderResult
        await act(async () => { renderer = render(tree()) })

        expect(latest.current).toBeNull()
        expect(mocks.cache.get(selectionKey('user-a'))).toBe(selected.id)

        mocks.memberships = [first, selected]
        mocks.loading = false
        await act(async () => { renderer.rerender(tree()) })

        expect(latest.current?.id).toBe(selected.id)
        await act(async () => { renderer.unmount() })
    })

    it('replaces a stored selection that is no longer a membership', async () => {
        const available = membership('member-a1')
        mocks.cache.set(selectionKey('user-a'), 'removed-member')
        mocks.memberships = [available]
        let renderer!: RenderResult
        await act(async () => { renderer = render(tree()) })

        expect(latest.current?.id).toBe(available.id)
        expect(mocks.cache.get(selectionKey('user-a'))).toBe(available.id)
        await act(async () => { renderer.unmount() })
    })

    it('keeps the selected league while memberships are unavailable, then validates a confirmed empty result', async () => {
        const first = membership('member-a1')
        const selected = membership('member-a2')
        mocks.cache.set(selectionKey('user-a'), selected.id)
        mocks.error = new Error('offline')
        let renderer!: RenderResult
        await act(async () => { renderer = render(tree()) })
        expect(latest.current).toBeNull()
        expect(mocks.cache.get(selectionKey('user-a'))).toBe(selected.id)

        mocks.memberships = [first, selected]
        mocks.error = null
        await act(async () => { renderer.rerender(tree()) })
        expect(latest.current?.id).toBe(selected.id)

        mocks.memberships = []
        await act(async () => { renderer.rerender(tree()) })
        expect(latest.current).toBeNull()
        expect(mocks.cache.has(selectionKey('user-a'))).toBe(false)
        await act(async () => { renderer.unmount() })
    })

    it('never carries a selected membership across authenticated users or signout', async () => {
        const selectedA = membership('member-a2')
        const selectedB = membership('member-b2')
        mocks.cache.set(selectionKey('user-a'), selectedA.id)
        mocks.cache.set(selectionKey('user-b'), selectedB.id)
        mocks.memberships = [membership('member-a1'), selectedA]
        let renderer!: RenderResult
        await act(async () => { renderer = render(tree()) })
        expect(latest.current?.id).toBe(selectedA.id)

        mocks.userId = 'user-b'
        mocks.memberships = [membership('member-b1'), selectedB]
        await act(async () => { renderer.rerender(tree()) })
        expect(latest.current?.id).toBe(selectedB.id)
        await act(async () => { latest.setCurrent(selectedA) })
        expect(latest.current?.id).toBe(selectedB.id)
        expect(mocks.cache.get(selectionKey('user-b'))).toBe(selectedB.id)

        mocks.userId = null
        mocks.memberships = []
        await act(async () => { renderer.rerender(tree()) })
        expect(latest.current).toBeNull()
        await act(async () => { renderer.unmount() })
    })
})
