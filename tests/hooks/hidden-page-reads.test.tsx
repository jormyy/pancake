// @vitest-environment happy-dom
// A hidden page or panel starts no reads, and returning to it starts each one once.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { prefetchLeagueViews } from '@/components/league/prefetchLeagueViews'
import { useComparePlayerData } from '@/components/players/useComparePlayerData'
import { useAutoIrNotices } from '@/hooks/use-auto-ir-notices'
import { useSavedPlayers } from '@/hooks/use-saved-players'
import { setSessionOwner } from '@/lib/session-cache-registry'

const reads = vi.hoisted(() => ({ view: vi.fn(), saved: vi.fn(), compare: vi.fn(), notices: vi.fn() }))
vi.mock('@/lib/cache/screen-cache', () => ({ readScreenView: reads.view }))
vi.mock('@/lib/cache/screen-scope', () => ({ screenScope: (_screen: string, _league: string, _member: string, params: { tab: string }) => params }))
vi.mock('@/lib/saved-players', () => ({ fetchSavedPlayerIds: reads.saved, normalizeSavedPlayerIds: (ids: Set<string>) => [...ids],
    readSavedPlayersCache: () => [], setPlayerSaved: vi.fn(), writeSavedPlayersCache: vi.fn() }))
vi.mock('@/lib/player-compare', () => ({ loadComparePlayer: reads.compare }))
vi.mock('@/lib/lineup/ir-notice-read', () => ({ readAutoIrNotices: reads.notices }))

let visibility: DocumentVisibilityState = 'visible'
const show = (next: DocumentVisibilityState) => act(async () => {
    visibility = next
    document.dispatchEvent(new Event('visibilitychange'))
})

beforeEach(() => {
    visibility = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
    setSessionOwner('owner')
    for (const read of Object.values(reads)) read.mockReset()
    reads.view.mockResolvedValue({})
    reads.saved.mockResolvedValue([])
    reads.compare.mockResolvedValue({ games: [] })
    reads.notices.mockResolvedValue({ enabled: true, notices: [] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

it('pauses league prefetches while hidden and finishes them on return', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestIdleCallback', undefined)
    await show('hidden')
    const cancel = prefetchLeagueViews('league', 'member')
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(reads.view).not.toHaveBeenCalled()
    await show('visible')
    expect(reads.view).toHaveBeenCalledTimes(5)
    cancel()
    vi.unstubAllGlobals()
})

it('reads saved players only once the page is visible', async () => {
    await show('hidden')
    const view = renderHook(() => useSavedPlayers({ accountId: 'owner', leagueId: 'league', memberId: 'member' }))
    await act(async () => {})
    expect(reads.saved).not.toHaveBeenCalled()
    await show('visible')
    expect(reads.saved).toHaveBeenCalledOnce()
    expect(view.result.current.verified).toBe(true)
})

it('loads a compared player only for an active panel and keeps it when the panel is hidden', async () => {
    const view = renderHook(({ active }) => useComparePlayerData('player', 'league', true, active), { initialProps: { active: false } })
    await act(async () => {})
    expect(reads.compare).not.toHaveBeenCalled()
    await act(async () => view.rerender({ active: true }))
    await act(async () => view.rerender({ active: false }))
    expect(view.result.current.data).toEqual({ games: [] })
    await act(async () => view.rerender({ active: true }))
    expect(reads.compare).toHaveBeenCalledOnce()
})

it('reads IR notices once for the focus and visible of one return', async () => {
    renderHook(() => useAutoIrNotices({ leagueId: 'league', seasonId: 'season', ownerKey: 'owner', online: true }))
    await act(async () => {})
    await show('hidden')
    reads.notices.mockClear()
    reads.notices.mockReturnValue(new Promise(() => {}))
    await show('visible')
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(reads.notices).toHaveBeenCalledOnce()
})
