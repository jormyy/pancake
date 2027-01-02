// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { usePlayerSearch } from '@/hooks/use-player-search'
import { setSessionOwner } from '@/lib/session-cache-registry'

const reads = vi.hoisted(() => ({ view: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: (scope: unknown) => { reads.view(scope); return { refresh: async () => {} } } }))

// A session read that React Compiler holds from mount would carry the former account's settled search
// text into the replacement account's first read until the debounce expires.
it('searches for the typed text at once when the account is replaced without a remount', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    setSessionOwner('u1')
    const { result, rerender, unmount } = renderHook((owner: string) => usePlayerSearch('l1', new Map(), new Set(), `member-${owner}`, { ownerId: owner }), { initialProps: 'u1' })
    await act(async () => { result.current.search.setQuery('ab') })
    await act(async () => {
        setSessionOwner('u2')
        rerender('u2')
    })
    expect(reads.view.mock.calls.at(-1)?.[0]).toMatchObject({ accountId: 'u2', memberId: 'member-u2', params: { query: 'ab' } })
    unmount()
    vi.useRealTimers()
})
