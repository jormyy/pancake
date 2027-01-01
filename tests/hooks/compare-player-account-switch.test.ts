// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useComparePlayerData } from '@/components/players/useComparePlayerData'
import type { ComparePlayerData } from '@/lib/player-compare'
import { setSessionOwner } from '@/lib/session-cache-registry'

const api = vi.hoisted(() => ({ load: vi.fn<() => Promise<unknown>>() }))
vi.mock('@/lib/player-compare', () => ({ loadComparePlayer: api.load }))

// PANC-631: React Compiler kept the generation read at mount, so the former account's read stayed on screen.
it('loads again for a replacement account without a remount', async () => {
    const first = { owner: 'first' } as unknown as ComparePlayerData
    const second = { owner: 'second' } as unknown as ComparePlayerData
    api.load.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    setSessionOwner('u1')
    const { result, rerender, unmount } = renderHook(() => useComparePlayerData('player', 'league', true))
    await act(async () => {})
    expect(result.current.data).toBe(first)
    await act(async () => {
        setSessionOwner('u2')
        rerender()
    })
    expect(result.current.data).toBe(second)
    unmount()
})
