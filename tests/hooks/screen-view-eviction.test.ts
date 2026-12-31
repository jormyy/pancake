// @vitest-environment happy-dom
import { boundary, held } from '../helpers/screen-view-boundary'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useScreenView } from '@/hooks/use-screen-view'
import { cachedScreenView, saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'

afterEach(() => { vi.restoreAllMocks() })

// An inactive screen can lose its cache slot to other searches, even though its mounted list is still usable.
it.each(['refocus', 'reconnect'])('retains only the displayed session and scope across eviction and %s', async reason => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    const roster = screenScope('roster', 'league', 'member')
    const saved = { claims: [{ id: 'waiver-1', bidAmount: 17 }] }
    const next = held<typeof saved>()
    boundary.read.mockResolvedValueOnce(saved).mockReturnValueOnce(next.promise)
    const view = renderHook(scope => useScreenView<typeof saved>(scope), { initialProps: roster })
    try {
        await waitFor(() => expect(view.result.current.data).toEqual(saved))
        const shown = view.result.current.data
        expect(cachedScreenView(roster)?.value).toEqual(saved)
        if (reason === 'refocus') boundary.focused = false
        else boundary.online = false
        view.rerender(roster)
        expect(view.result.current.offline).toBe(reason === 'reconnect')
        for (let i = 1; i <= 50; i++) {
            const query = `Player${String(i).padStart(3, '0')}`
            saveScreenView(screenScope('players', 'league', 'member', { query }), { players: [{ display_name: query }] }, '1')
        }
        expect(cachedScreenView(roster)).toBeUndefined()
        boundary.focused = boundary.online = true
        view.rerender(roster)
        await waitFor(() => expect(boundary.read).toHaveBeenCalledTimes(2))
        expect(view.result.current.data).toBe(shown)
        expect(view.result.current.refreshing).toBe(true)
        await act(async () => { next.reject(new Error('Roster unavailable')) })
        await waitFor(() => expect(view.result.current.error?.message).toBe('Roster unavailable'))
        expect(view.result.current.data).toBe(shown)
        boundary.online = false
        if (reason === 'refocus') boundary.generation++
        view.rerender(reason === 'refocus' ? roster : { ...roster, memberId: 'other' })
        expect(view.result.current.data).toBeUndefined()
    } finally { view.unmount() }
})
