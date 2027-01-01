// @vitest-environment happy-dom
import { isSending } from '@/lib/sending'
import React from 'react'
import { act, fireEvent, render, type RenderResult } from '@testing-library/react'
import { FeedbackProvider } from '@/components/ui/feedback'
import { textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RosterScreen from '@/components/screens/tabs/roster'
import { WaiversSection } from '@/components/waivers/WaiversSection'
import { memberTransactionState } from '@/tests/helpers/fixtures'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'

const mocks = vi.hoisted(() => ({ roster: vi.fn(), claims: vi.fn(), post: vi.fn(), push: vi.fn() }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: function useScreenView() {
    const [data, setData] = React.useState<Record<string, unknown>>()
    const refresh = React.useCallback(async (force = false) => {
        setData({ roster: [], picks: [], claims: await mocks.claims(force), avgMap: {}, avgStatsMap: {}, waiverPriority: 6, faabBalance: 100,
            slotPlan: { slots: [], assignments: {} }, transactionState: memberTransactionState({ faabBalance: 100, weeklyAddLimit: 2, weeklyAddCount: 0 }), taxiExitPlayerIds: [] })
    }, [])
    React.useEffect(() => { void refresh() }, [refresh])
    return { data, loading: !data, error: null, refresh }
} }))
vi.mock('@/lib/navigation', async () => {
    const ReactModule = await import('react')
    return {
        useRouter: () => ({ push: mocks.push, setParams: vi.fn() }),
        useLocalSearchParams: () => ({}),
        useIsFocused: () => true,
        useFocusEffect: (callback: React.EffectCallback) =>
            ReactModule.useEffect(callback, [callback]),
    }
})
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn(), confirmAction: vi.fn() }))
vi.mock('@/lib/roster-locks', () => ({ getRosterStatusChangeLockMessage: async () => null }))
vi.mock('expo-haptics', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ impactAsync: vi.fn(), ImpactFeedbackStyle: { Medium: mockHost('Medium') } }) })
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', async () => { return ({ useLeagueContext: () => ({
    current: { id: 'member', team_name: 'Team' }, currentLeague: { id: 'league', status: 'active', waiver_mode: 'faab' }, loading: false,
}) }) })
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
vi.mock('@/hooks/use-draft-room-launcher', () => ({ useDraftRoomLauncher: () => ({ openDraftRoom: vi.fn() }) }))
vi.mock('@/lib/roster', () => ({ getRoster: mocks.roster, isIREligible: () => false }))
vi.mock('@/lib/trades', () => ({ getPicksForMember: async () => [] }))
vi.mock('@/lib/waivers', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/waivers')>(), getMyWaiverClaims: mocks.claims, getMyWaiverPriority: async () => 6,
}))
vi.mock('@/lib/shared/api', () => ({ apiPost: mocks.post }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/roster-stats', () => ({ EMPTY_AVG_MAP: new Map(), EMPTY_STATS_MAP: new Map(), getRosterStatsMaps: async () => ({ avgMap: new Map(), avgStatsMap: new Map() }) }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => null, writePersistentCache: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ reportRealtimeCleanup: vi.fn(), subscribeToTableChanges: vi.fn(), unsubscribeFromTableChanges: vi.fn() }))
vi.mock('@/lib/lineup', () => ({ getRosterSlotPlan: async () => ({ slots: [], assignments: {} }) }))
vi.mock('@/lib/shared/season', () => ({ getActiveSeasonId: async () => 'season' }))
vi.mock('@/lib/league', () => ({ isTradingClosed: () => false, getMemberTransactionState: async () => memberTransactionState({ faabBalance: 100, weeklyAddLimit: 2, weeklyAddCount: 0 }) }))
vi.mock('@/lib/format', () => ({ countLabel: String }))
vi.mock('@/components/ui', async () => {
    const { mockHost } = await import('@/tests/helpers/mock-host')
    return {
        Page: mockHost('Page'),
        PageHeader: (await import('@/components/ui/Page')).PageHeader,
        Button: mockHost('Button'),
        LoadingState: mockHost('LoadingState'),
        Card: (await import('@/components/ui/Card')).Card,
        usePageMetrics: () => ({ padX: 16, usableWidth: 358 }),
    }
})
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/components/NoLeagueState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ NoLeagueState: mockHost('NoLeagueState') }) })
vi.mock('@/components/roster/RosterItems', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({
    RosterClaimItem: mockHost('RosterClaimItem'), RosterSectionBand: mockHost('RosterSectionBand'), RosterSlotTag: mockHost('RosterSlotTag'), ROSTER_SLOT_TAG_WIDTH: 52,
}) })
vi.mock('@/components/roster/RosterPlayerSheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ RosterPlayerSheet: mockHost('RosterPlayerSheet') }) })
vi.mock('@/components/roster/RosterTrimBanner', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ RosterTrimBanner: mockHost('RosterTrimBanner') }) })
vi.mock('@/components/ActivationOverflowModal', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ActivationOverflowModal: mockHost('ActivationOverflowModal') }) })
vi.mock('@/components/IRSwapModal', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ IRSwapModal: mockHost('IRSwapModal') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/Badge', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Badge: mockHost('Badge') }) })
vi.mock('@/components/IRResolutionModal', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ IRResolutionModal: mockHost('IRResolutionModal') }) })
let screen: RenderResult
const claim = { id: 'claim', playerId: 'player', playerName: 'Player', dropPlayerId: null, status: 'pending', processDate: '2099-10-28' }
beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    setSessionOwner('user')
    clearSessionCaches()
    mocks.roster.mockResolvedValue([])
    mocks.claims.mockResolvedValue([claim])
    mocks.post.mockResolvedValue({ claimOrder: 1 })
})
afterEach(async () => { await act(async () => screen?.unmount()); vi.useRealTimers() })

it('refreshes only Waivers after bid, reorder and confirmed cancellation, blocking repeats until refresh', async () => {
    const section = React.createElement(WaiversSection, { active: true, onFindPlayer: vi.fn() })
    await act(async () => { screen = render(React.createElement(FeedbackProvider, null, section)) })
    const row = () => findMock(screen.baseElement, 'RosterClaimItem')
    const queuedForLeague = { queueLeagueId: 'league' }
    expect(mocks.claims.mock.calls).toEqual([[false]])
    await act(async () => { await row().props.onEditBid({ ...claim, dropPlayerId: 'old-drop' }, 5) })
    expect(mocks.post).toHaveBeenCalledExactlyOnceWith('/waivers/claims/claim/bid', { memberId: 'member', bidAmount: 5 }, queuedForLeague)
    expect(mocks.claims.mock.calls).toEqual([[false], [true]])
    await act(async () => { row().props.onReorder('claim', 'up') })
    expect(mocks.post).toHaveBeenLastCalledWith('/waivers/claims/claim/reorder', { memberId: 'member', direction: 'up' }, queuedForLeague)
    expect(mocks.claims.mock.calls).toEqual([[false], [true], [true]])

    const pending = Promise.withResolvers<void>()
    mocks.post.mockReturnValueOnce(pending.promise)
    await act(async () => { row().props.onCancel('claim'); row().props.onCancel('claim') })
    expect(mocks.post).toHaveBeenCalledTimes(2)
    expect(screen.baseElement.textContent).toContain('Cancel claim for Player?')
    await act(async () => { fireEvent.click(screen.getByLabelText('Cancel claim')) })
    expect(screen.queryByLabelText('Cancel claim')).toBeNull()
    expect(isSending(row().props.cancellingId, 'claim')).toBe(true)
    await act(async () => { row().props.onCancel('claim') })
    expect(screen.queryByLabelText('Cancel claim')).toBeNull()
    expect(mocks.post).toHaveBeenCalledTimes(3)
    expect(mocks.post).toHaveBeenLastCalledWith('/waivers/claims/claim/cancel', { memberId: 'member' }, queuedForLeague)
    expect(mocks.claims).toHaveBeenCalledTimes(3)
    mocks.claims.mockResolvedValue([])
    await act(async () => { pending.resolve() })
    expect(mocks.claims.mock.calls).toEqual([[false], [true], [true], [true]])
    expect(findAllMocks(screen.baseElement, 'RosterClaimItem')).toHaveLength(0)
    expect(mocks.roster).not.toHaveBeenCalled()
})

it('keeps the Roster shortcut inert until claims arrive, then opens Waivers', async () => {
    const pending = Promise.withResolvers<(typeof claim)[]>()
    mocks.claims.mockReturnValueOnce(pending.promise)
    screen = render(React.createElement(RosterScreen))
    const shortcut = screen.getByRole('button', { name: /waivers|pending claims/i })
    fireEvent.click(shortcut)
    expect(mocks.push).not.toHaveBeenCalled()
    expect(shortcut.hasAttribute('disabled')).toBe(true)
    expect(shortcut.textContent).toBe('Waivers')
    expect(shortcut.getAttribute('aria-label')).toBe('Waivers')

    await act(async () => pending.resolve([claim]))
    fireEvent.click(screen.getByLabelText('1 pending claims, open Waivers'))
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith('/players?section=waivers')
    expect(mocks.claims).toHaveBeenCalledTimes(1)
    expect(findAllMocks(screen.baseElement, 'RosterClaimItem')).toHaveLength(0)
})

it('keeps the Waivers budget, priority, next run and pickup count without explanatory prose', async () => {
    await act(async () => { screen = render(React.createElement(WaiversSection, { active: true, onFindPlayer: vi.fn() })) })
    const text = textHosts(screen.baseElement).map(node => React.Children.toArray(node.textContent).join('')).join(' ')
    expect(text).toContain('Available FAAB $100')
    expect(text).toContain('Priority #6')
    expect(text).toContain('Next run ')
    expect(text).toContain('Pickups 0/2 this week')
    expect(text).not.toMatch(/Dropped players wait|Bids stay private|Higher bids go first|Claim order decides|Successful pickups|scoring week/)
})
