// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { useDraftRoomLauncher } from '@/hooks/use-draft-room-launcher'

const site = vi.hoisted(() => ({ preload: vi.fn(), acquire: vi.fn(), validated: false, status: 'drafting' }))
vi.mock('@/lib/draft', () => ({ acquireJoinableDraft: site.acquire }))
vi.mock('@/lib/deferred-screens', () => ({ preloadDeferredScreenForPathname: site.preload }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({}) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: { id: 'member', leagues: { id: 'league', status: site.status } }, membershipValidated: site.validated,
}) }))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn() }))

afterEach(cleanup)

it('warms room code for a verified drafting league without reading its turn or joining it', () => {
    setSessionOwner('account')
    const view = renderHook((league: string) => useDraftRoomLauncher(league), { initialProps: 'league' })
    expect(site.preload).not.toHaveBeenCalled()
    site.validated = true
    view.rerender('other')
    site.status = 'active'
    view.rerender('league')
    expect(site.preload).not.toHaveBeenCalled()
    site.status = 'drafting'
    view.rerender('league')
    expect(site.preload.mock.calls.map(([path]) => path)).toEqual(['/draft-room', '/rookie-draft-room'])
    expect(site.acquire).not.toHaveBeenCalled()
})
