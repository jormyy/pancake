// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useProfileResource } from '@/hooks/use-profile-resource'
import { clearSessionCaches, sessionGeneration, setSessionOwner } from '@/lib/session-cache-registry'
import { clearScreenViews } from '@/lib/cache/screen-cache'

vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'june' }, access_token: 'fixture' } } }) } } }))

const server = { display_name: 'June' }
afterEach(() => { clearSessionCaches(); clearScreenViews(); vi.unstubAllGlobals() })

it('reads Profile again when the same person signs out and back in while it is open', async () => {
    const read = vi.fn(async () => new Response(JSON.stringify({
        profile: { id: 'june', username: 'junemaple', avatar_url: null, created_at: '', ...server }, preferences: { tradeEnabled: true },
    })))
    vi.stubGlobal('fetch', read)
    setSessionOwner('june')
    const before = sessionGeneration()
    const { result, unmount } = renderHook(() => useProfileResource('june'))
    await waitFor(() => expect(result.current.profile?.display_name).toBe('June'))
    server.display_name = 'June Maple'
    await act(async () => { setSessionOwner(null); setSessionOwner('june') })
    expect(sessionGeneration()).toBeGreaterThan(before)
    await waitFor(() => expect(result.current.profile?.display_name).toBe('June Maple'))
    expect(read).toHaveBeenCalledTimes(2)
    unmount()
})
