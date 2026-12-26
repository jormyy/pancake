// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import CreateLeagueScreen from '@/components/screens/modals/create-league'
import { useLeagueScreenState } from '@/hooks/use-league-screen-state'

const mocks = vi.hoisted(() => ({ copy: vi.fn(), share: vi.fn(), alert: vi.fn(), success: vi.fn(), refresh: vi.fn(), back: vi.fn() }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, Stack: { Screen: () => null }, useRouter: () => ({ push: vi.fn(), setParams: vi.fn() }), useLocalSearchParams: () => ({}) }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1440, height: 900 }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league', invite_code: mockHost('TEST-INVITE') }, refresh: mocks.refresh }) }) })
vi.mock('@/lib/league', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ createLeague: async () => ({ invite_code: mockHost('TEST-INVITE') }) }) })
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Input: mockHost('Input'), Button: mockHost('Button'), usePageMetrics: () => ({ padX: 16 }) }) })
vi.mock('@/components/ui/ModalScreen', () => ({ ModalScreen: ({ actions, children }: React.PropsWithChildren<{ actions: React.ReactNode }>) => React.createElement('div', null, actions, children) }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => mocks.back }))
vi.mock('@/lib/alert', () => ({ showAlert: mocks.alert, showSuccess: mocks.success }))
vi.mock('@/hooks/use-league-tab-resources', () => ({ useLeagueTabResources: () => ({ mockRooms: [], invalidateTab: vi.fn() }) }))
vi.mock('@/hooks/use-league-draft-controller', () => ({ useLeagueDraftController: () => ({ fetchActiveDraft: vi.fn() }) }))
vi.mock('@/hooks/use-mock-rooms-controller', () => ({ useMockRoomsController: () => ({}) }))
vi.mock('@/lib/realtime', () => ({
    debounceRealtimeRefresh: () => ({ trigger: vi.fn(), cancel: vi.fn() }), subscribeToTableChanges: vi.fn(),
    disposeTableChangeSubscription: vi.fn(), reportRealtimeCleanup: vi.fn(),
}))
let screen: RenderResult
let share: () => Promise<void>
const mount = async (flow: string) => {
    if (flow === 'settings') {
        const Probe = () => { share = useLeagueScreenState().shareInviteCode; return null }
        await act(async () => { screen = render(React.createElement(Probe)) })
        return
    }
    await act(async () => { screen = render(React.createElement(CreateLeagueScreen)) })
    for (const label of ['League name', 'Your team name']) {
        await act(async () => { findAllMocks(screen.baseElement, 'Input').find((input) => input.props['aria-label'] === label)!.props.onChange('Test name') })
    }
    await act(async () => { await findAllMocks(screen.baseElement, 'Button').find((button) => button.props['aria-label'] === 'Create league')!.props.onClick() })
    share = findAllMocks(screen.baseElement, 'Button').find((button) => button.props['aria-label'] === 'Share invite code')!.props.onClick
}
beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('navigator', { clipboard: { writeText: mocks.copy } })
    mocks.share.mockRejectedValue(new Error('Share is not supported in this browser'))
})
afterEach(async () => { await act(async () => screen?.unmount()); vi.unstubAllGlobals() })
it.each(['create', 'settings'])('%s shares by clipboard when Web Share is unavailable', async (flow) => {
    await mount(flow)
    await act(async () => { await expect(share()).resolves.toBeUndefined() })
    expect(mocks.copy).toHaveBeenCalledOnce()
    expect(mocks.copy.mock.calls[0][0]).toContain('TEST-INVITE')
    expect(mocks.success).toHaveBeenCalledOnce()
    expect(mocks.share).not.toHaveBeenCalled()
})
it.each(['create', 'settings'])('%s reports a clipboard failure and allows retry', async (flow) => {
    mocks.copy.mockRejectedValueOnce(new Error('Permission denied')).mockResolvedValueOnce(undefined)
    await mount(flow)
    await act(async () => { await expect(share()).resolves.toBeUndefined() })
    expect(mocks.alert).toHaveBeenCalledOnce()
    await act(async () => { await expect(share()).resolves.toBeUndefined() })
    expect(mocks.copy).toHaveBeenCalledTimes(2)
    expect(mocks.success).toHaveBeenCalledOnce()
})
it.each(['create', 'settings'])('%s provides manual copy guidance when neither browser API exists', async (flow) => {
    vi.stubGlobal('navigator', {})
    await mount(flow)
    await act(async () => { await expect(share()).resolves.toBeUndefined() })
    expect(mocks.alert).toHaveBeenCalledWith('Sharing unavailable', 'Copy the invite code shown on this page.')
    expect(mocks.copy).not.toHaveBeenCalled()
    expect(mocks.share).not.toHaveBeenCalled()
})
it.each(['create', 'settings'])('%s treats a cancelled share as cancellation and allows retry', async (flow) => {
    vi.stubGlobal('navigator', { share: mocks.share, clipboard: { writeText: mocks.copy } })
    mocks.share.mockRejectedValueOnce(Object.assign(new Error('Cancelled'), { name: 'AbortError' })).mockResolvedValueOnce(undefined)
    await mount(flow)
    await act(async () => { await expect(share()).resolves.toBeUndefined() })
    expect(mocks.alert).not.toHaveBeenCalled()
    await act(async () => { await expect(share()).resolves.toBeUndefined() })
    expect(mocks.share).toHaveBeenCalledTimes(2)
    expect(mocks.copy).not.toHaveBeenCalled()
})
