// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useScreenView } from '@/hooks/use-screen-view'
import { clearScreenViews } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'
import { authSession } from '../helpers/auth-session'

vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))
vi.mock('@/lib/supabase', () => ({
    readStoredAuthState: () => ({ status: 'valid', session: authSession('account') }),
    supabase: { auth: { getSession: async () => ({ data: { session: authSession('account') } }) } },
}))
afterEach(() => { clearSessionCaches(); clearScreenViews(); vi.unstubAllGlobals() })

const home = screenScope('home', 'league', 'member', { date: '2026-10-27' }, 'account')

// A screen that stayed open while the same person signed out and back in kept what it had read before, with no
// check running and no Retry.
it('reads an open screen again when the same person signs out and back in', async () => {
    const server = { version: '1', starter: 'Trae Young' }
    vi.stubGlobal('fetch', vi.fn(async (input: string) => Response.json(input.includes('/version')
        ? { version: server.version, changes: [] } : { context: { version: server.version }, starter: server.starter })))
    setSessionOwner('account')
    const { result, unmount } = renderHook(() => {
        const view = useScreenView<{ starter: string }>(home)
        return { starter: view.data?.starter, waiting: view.loading || view.refreshing, error: view.error?.message }
    })
    await waitFor(() => expect(result.current).toEqual({ starter: 'Trae Young', waiting: false, error: undefined }))
    Object.assign(server, { version: '2', starter: 'Dyson Daniels' })
    await act(async () => { setSessionOwner(null); setSessionOwner('account') })
    await waitFor(() => expect(result.current).toEqual({ starter: 'Dyson Daniels', waiting: false, error: undefined }))
    unmount()
})
