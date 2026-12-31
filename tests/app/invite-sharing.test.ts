// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findMockByProps } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import JoinLeagueScreen from '@/components/screens/modals/join-league'
import CreateLeagueScreen from '@/components/screens/modals/create-league'
import { useLeagueScreenState } from '@/hooks/use-league-screen-state'

const mocks = vi.hoisted(() => ({ create: vi.fn(), join: vi.fn(), copy: vi.fn(), share: vi.fn(), alert: vi.fn(), success: vi.fn(), refresh: vi.fn(), back: vi.fn() }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, Stack: { Screen: () => null }, useRouter: () => ({ push: vi.fn(), setParams: vi.fn() }), useLocalSearchParams: () => ({}) }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1440, height: 900 }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', async () => { return ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league', invite_code: 'TEST-INVITE' }, refresh: mocks.refresh }) }) })
vi.mock('@/lib/league', () => ({ createLeague: mocks.create, joinLeague: mocks.join }))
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
const control = (label: string) => findMockByProps(screen.baseElement, { 'aria-label': label }).props
async function fillNames() {
    screen = render(React.createElement(CreateLeagueScreen))
    for (const label of ['League name', 'Your team name']) {
        await act(async () => control(label).onChange('Test name'))
    }
}
const mount = async (flow: string) => {
    if (flow === 'settings') {
        const Probe = () => { share = useLeagueScreenState().shareInviteCode; return null }
        await act(async () => { screen = render(React.createElement(Probe)) })
        return
    }
    await fillNames()
    await act(async () => control('Create league').onClick())
    share = control('Share invite code').onClick
}
beforeEach(() => {
    vi.resetAllMocks()
    mocks.create.mockResolvedValue({ invite_code: 'TEST-INVITE' })
    vi.stubGlobal('navigator', { clipboard: { writeText: mocks.copy } })
    mocks.share.mockRejectedValue(new Error('Share is not supported in this browser'))
})
afterEach(async () => { await act(async () => screen?.unmount()); vi.unstubAllGlobals() })
it('does not pop the replacement Create form when an earlier Join succeeds', async () => {
    const reply = Promise.withResolvers<void>()
    mocks.join.mockReturnValueOnce(reply.promise)
    screen = render(React.createElement(JoinLeagueScreen))
    await act(async () => {
        control('Invite code').onChange('MAPLECITY2026001')
        control('Your team name').onChange('Maple City')
    })
    let joining!: Promise<void>
    await act(async () => { joining = control('Join league').onClick() })
    expect(mocks.join).toHaveBeenCalledOnce()
    screen.unmount()
    await fillNames()
    await act(async () => { reply.resolve(); await joining })
    expect(mocks.back).not.toHaveBeenCalled()
    expect(control('League name').value).toBe('Test name')
})

it.each(['250.99', '250 dollars', '250e2', '9007199254740993'])('rejects the entire pasted auction budget %s', async budget => {
    await fillNames()
    await act(async () => control('Auction budget per team').onChange(budget))
    await act(async () => control('Create league').onClick())
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.refresh).not.toHaveBeenCalled()
    expect(screen.baseElement.textContent).toContain('whole')
    await act(async () => control('Auction budget per team').onChange(' 250 '))
    await act(async () => control('Create league').onClick())
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith('user', 'Test name', 'Test name', 250)
})

it.each(['create', 'settings'])('%s shares by clipboard when Web Share is unavailable', async (flow) => {
    await mount(flow)
    await act(async () => { await expect(share()).resolves.toBeUndefined() })
    expect(mocks.copy).toHaveBeenCalledOnce()
    expect(mocks.copy.mock.calls[0][0]).toMatch(/\bleague\b.*TEST-INVITE/i)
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
