// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { usePendingMutations } from '@/hooks/use-pending-mutations'
import { setSessionOwner } from '@/lib/session-cache-registry'

const queue = vi.hoisted(() => ({ jobs: [] as never[], replay: vi.fn(async () => {}) }))
vi.mock('@/lib/cache/mutation-queue', () => ({
    discardMutation: vi.fn(), retryMutation: vi.fn(), replayMutations: queue.replay,
    mutationSnapshot: () => queue.jobs, subscribeMutations: () => () => {},
}))

// PANC-631: React Compiler kept the generation read at mount, so a new session never replayed saved actions.
it('replays saved actions when the session is replaced without a remount', async () => {
    setSessionOwner('u1')
    const { unmount } = renderHook(() => usePendingMutations('u1'))
    expect(queue.replay).toHaveBeenCalledTimes(1)
    // The account ID the hook is given never changes here: only the session generation can ask for the replay.
    await act(async () => {
        setSessionOwner(null)
        setSessionOwner('u1')
    })
    expect(queue.replay).toHaveBeenCalledTimes(2)
    unmount()
})
