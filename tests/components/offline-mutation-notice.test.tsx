// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enumerableStorage } from '../helpers/enumerable-storage'

const contextState = vi.hoisted(() => ({
    userId: 'user-1' as string | null,
    leagueId: 'league-A' as string | null,
    memberships: [
        { id: 'mem-a', role: 'member', team_name: 'Team A', leagues: { id: 'league-A', name: 'Dynasty League' } },
        { id: 'mem-b', role: 'member', team_name: 'Team B', leagues: { id: 'league-B', name: 'Keeper League' } },
    ],
}))


vi.mock('@/hooks/use-auth', () => ({
    useAuth: () => ({ user: contextState.userId ? { id: contextState.userId } : null }),
}))

vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => {
        const current = contextState.memberships.find(m => m.leagues.id === contextState.leagueId) ?? null
        return {
            memberships: contextState.memberships,
            current,
            currentLeague: current?.leagues ?? null,
        }
    },
}))

const values = new Map<string, string>()
let online = false
const storage = enumerableStorage({
    get length() { return values.size },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => { values.set(name, value) },
    removeItem: (name: string) => { values.delete(name) },
}, () => [...values.keys()])

beforeEach(() => {
    vi.resetModules()
    values.clear()
    online = false
    contextState.userId = 'user-1'
    contextState.leagueId = 'league-A'
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage })
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online })
})

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe('OfflineMutationNotice', () => {
    it('shows pending waiver rows without scanning browser storage per player', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { PendingMutationBadge } = await import('@/components/PendingMutationBadge')
        const { OfflineMutationNotice } = await import('@/components/OfflineMutationNotice')
        const claim = '6d226308-5169-4c8a-b2ba-4b176ba59645'
        const member = 'd6a0edaf-a6cb-415e-a57f-18f1646ed57b'
        void queue.queueMutation({ accountId: 'user-1', leagueId: 'league-A', rowIds: [claim, member],
            path: `/waivers/claims/${claim}/cancel`, body: JSON.stringify({ memberId: member }) }).catch(() => {})
        render(<OfflineMutationNotice />)
        const reads = vi.spyOn(storage, 'getItem')
        render(<><PendingMutationBadge rowId={claim} /><PendingMutationBadge rowId={member} /></>)
        expect(screen.getAllByText('Pending')).toHaveLength(2)
        expect(reads).not.toHaveBeenCalled()
        const id = queue.pendingMutations('user-1')[0].id
        const key = `pancake:offline-mutation-done:v1:user-1:${id}`
        storage.setItem(key, String(Date.now()))
        await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key })) })
        expect(screen.queryByText('Pending')).toBeNull()
        expect(queue.pendingMutations('user-1')).toEqual([])
    })

    it('shows the server error and Discard button for a permanent 4xx rejection and removes it on Discard', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { RequestError } = await import('@/lib/shared/errors')
        const { OfflineMutationNotice } = await import('@/components/OfflineMutationNotice')

        queue.configureMutationReplay(async () => {
            throw new RequestError('This player is already on a roster.', { status: 409 })
        })
        const req = queue.queueMutation({ accountId: 'user-1', leagueId: 'league-A', rowIds: ['p1'], path: '/add', body: '{}' })
        req.catch(() => {})
        online = true
        await queue.replayMutations()

        render(<OfflineMutationNotice />)
        expect(screen.getByText('This player is already on a roster.')).toBeTruthy()
        expect(screen.queryByRole('button', { name: 'Retry saved action' })).toBeNull()
        const discard = screen.getByRole('button', { name: 'Discard saved action' })

        await act(async () => { fireEvent.click(discard) })
        expect(screen.queryByText('This player is already on a roster.')).toBeNull()
        expect(queue.pendingMutations('user-1')).toEqual([])
    })

    it('surfaces a failed action with league name, error, and Discard even after switching to another league', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { RequestError } = await import('@/lib/shared/errors')
        const { OfflineMutationNotice } = await import('@/components/OfflineMutationNotice')

        queue.configureMutationReplay(async () => {
            throw new RequestError('This player is already on a roster.', { status: 409 })
        })
        const req = queue.queueMutation({ accountId: 'user-1', leagueId: 'league-A', rowIds: ['p1'], path: '/add', body: '{}' })
        req.catch(() => {})
        online = true
        await queue.replayMutations()

        contextState.leagueId = 'league-B'
        render(<OfflineMutationNotice />)
        expect(screen.getByText(/Dynasty League/)).toBeTruthy()
        expect(screen.getByText('This player is already on a roster.')).toBeTruthy()
        const discard = screen.getByRole('button', { name: 'Discard saved action' })

        await act(async () => { fireEvent.click(discard) })
        expect(queue.pendingMutations('user-1')).toEqual([])
    })

    it('shows error text plus both Retry and Discard buttons for retryable failures', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { RequestError } = await import('@/lib/shared/errors')
        const { OfflineMutationNotice } = await import('@/components/OfflineMutationNotice')

        const sender = vi.fn()
            .mockRejectedValueOnce(new RequestError('Service temporarily unavailable.', { status: 503 }))
            .mockResolvedValueOnce('saved')
        queue.configureMutationReplay(sender)
        const req = queue.queueMutation({ accountId: 'user-1', leagueId: 'league-A', rowIds: ['p1'], path: '/waivers/claims', body: '{}' })
        req.catch(() => {})
        online = true
        await queue.replayMutations()

        render(<OfflineMutationNotice />)
        expect(screen.getByText('Your action is saved. It needs another try.')).toBeTruthy()
        expect(screen.getByText('Service temporarily unavailable.')).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Discard saved action' })).toBeTruthy()
        const retry = screen.getByRole('button', { name: 'Retry saved action' })

        await act(async () => {
            fireEvent.click(retry)
            await queue.replayMutations()
        })
        expect(sender).toHaveBeenCalledTimes(2)
        expect(queue.pendingMutations('user-1')).toEqual([])
    })

    it('preserves exact pending count text while offline with no failures', async () => {
        const session = await import('@/lib/session-cache-registry')
        session.setSessionOwner('user-1')
        const queue = await import('@/lib/cache/mutation-queue')
        const { OfflineMutationNotice } = await import('@/components/OfflineMutationNotice')

        const req = queue.queueMutation({ accountId: 'user-1', leagueId: 'league-A', rowIds: ['p1'], path: '/waivers/claims', body: '{}' })
        req.catch(() => {})

        render(<OfflineMutationNotice />)
        expect(screen.getByText('1 action pending')).toBeTruthy()
    })
})
