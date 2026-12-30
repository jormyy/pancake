// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findMock } from '@/tests/helpers/mock-host'
import { elements, labelOf, findAllByLabel, findByLabel, textHosts, pressables } from '@/tests/helpers/dom-tree'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RosterScreen from '@/components/screens/tabs/roster'
import { ClaimsPill } from '@/components/roster/ClaimsPill'
import type { RosterView } from '@/lib/cache/view-types'
import { WaiversSection } from '@/components/waivers/WaiversSection'
import { memberTransactionState } from '@/tests/helpers/fixtures'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/ui/Button', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/ui/Button')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, Button: spyComponent('Button', original.Button) }
})
vi.mock('@/components/ui/Card', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/ui/Card')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, Card: spyComponent('Card', original.Card) }
})

const mocks = vi.hoisted(() => ({ roster: vi.fn(), claims: vi.fn(), post: vi.fn(), push: vi.fn(), cancel: vi.fn(), edit: vi.fn(), reorder: vi.fn(), viewRead: vi.fn(), width: 358, online: true,
    view: { data: null as RosterView | null, loading: false, refreshing: false, error: null, refresh: vi.fn() },
}))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: (...args: unknown[]) => { mocks.viewRead(...args); return mocks.view } }))
vi.mock('@/lib/navigation', async () => {
    const ReactModule = await import('react')
    return { useRouter: () => ({ push: mocks.push, setParams: vi.fn() }), useLocalSearchParams: () => ({}), useIsFocused: () => true, useFocusEffect: (callback: React.EffectCallback) => ReactModule.useEffect(callback, [callback]) }
})
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn(), confirmAction: vi.fn() }))
vi.mock('@/lib/roster-locks', () => ({ getRosterStatusChangeLockMessage: async () => null }))
vi.mock('expo-haptics', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ impactAsync: vi.fn(), ImpactFeedbackStyle: { Medium: mockHost('Medium') } }) })
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: { id: 'member', team_name: 'Team' }, currentLeague: { id: 'league', status: 'active', waiver_mode: 'faab' }, loading: false,
}) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => mocks.online }))
vi.mock('@/hooks/use-draft-room-launcher', () => ({ useDraftRoomLauncher: () => ({ openDraftRoom: vi.fn() }) }))
vi.mock('@/lib/roster', () => ({ getRoster: mocks.roster, isIREligible: () => false }))
vi.mock('@/lib/trades', () => ({ getPicksForMember: async () => [] }))
vi.mock('@/lib/waivers', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/waivers')>(), getMyWaiverClaims: mocks.claims, getMyWaiverPriority: async () => 6, cancelWaiverClaim: mocks.cancel, editWaiverClaim: mocks.edit, reorderWaiverClaim: mocks.reorder,
}))
vi.mock('@/lib/shared/api', () => ({ apiPost: mocks.post }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/roster-stats', () => ({ EMPTY_AVG_MAP: new Map(), EMPTY_STATS_MAP: new Map(), getRosterStatsMaps: async () => ({ avgMap: new Map(), avgStatsMap: new Map() }) }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => null, writePersistentCache: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ reportRealtimeCleanup: vi.fn(), subscribeToTableChanges: vi.fn(), unsubscribeFromTableChanges: vi.fn() }))
vi.mock('@/lib/lineup', () => ({ getRosterSlotPlan: async () => ({ slots: [], assignments: {} }) }))
vi.mock('@/lib/shared/season', () => ({ getActiveSeasonId: async () => 'season' }))
vi.mock('@/lib/league', () => ({ isTradingClosed: () => false, getMemberTransactionState: async () => memberTransactionState({ faabBalance: 100, weeklyAddLimit: 2, weeklyAddCount: 0 }) }))
vi.mock('@/lib/format', () => ({ countLabel: String, formatAvgPoints: String, formatPoints: String, formatStat: String, playerHeadshotUrl: () => null }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Page: mockHost('Page'), PageHeader: mockHost('PageHeader'), LoadingState: mockHost('LoadingState'), Button: (await import('@/components/ui/Button')).Button, Card: (await import('@/components/ui/Card')).Card, usePageMetrics: () => ({ padX: 16, usableWidth: mocks.width }) }) })
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/components/NoLeagueState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ NoLeagueState: mockHost('NoLeagueState') }) })
vi.mock('@/components/roster/RosterItems', async importOriginal => { const { mockHost } = await import('@/tests/helpers/mock-host'); const { spyComponent } = await import('@/tests/helpers/component-spy')
    const actual = await importOriginal<typeof import('@/components/roster/RosterItems')>()
    return {
        ...actual, RosterClaimItem: spyComponent('RosterClaimItem', actual.RosterClaimItem),
        RosterSectionBand: mockHost('RosterSectionBand'), RosterSlotTag: mockHost('RosterSlotTag'), ROSTER_SLOT_TAG_WIDTH: 52,
    }
})
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))
vi.mock('@/components/Motion', () => ({
    PressButton: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('button', props, children),
    MotionView: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('div', props, children),
}))
vi.mock('@/components/roster/RosterPlayerSheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ RosterPlayerSheet: mockHost('RosterPlayerSheet') }) })
vi.mock('@/components/roster/RosterTrimBanner', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ RosterTrimBanner: mockHost('RosterTrimBanner') }) })
vi.mock('@/components/ActivationOverflowModal', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ActivationOverflowModal: mockHost('ActivationOverflowModal') }) })
vi.mock('@/components/IRSwapModal', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ IRSwapModal: mockHost('IRSwapModal') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/Badge', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Badge: mockHost('Badge'), InjuryBadge: mockHost('InjuryBadge') }) })
vi.mock('@/components/IRResolutionModal', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ IRResolutionModal: mockHost('IRResolutionModal') }) })
let screen: RenderResult
const claim = { id: 'claim', playerId: 'player', playerName: 'Player', playerNbaId: null, dropPlayerId: null, dropPlayerName: null, dropPlayerNbaId: null, status: 'pending', processDate: '2099-10-28', submittedAt: '2026-10-27', priorityAtSubmission: 6, bidAmount: 0, claimOrder: 1, failureReason: null }
beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    setSessionOwner('user')
    clearSessionCaches()
    mocks.roster.mockResolvedValue([])
    mocks.claims.mockResolvedValue([claim])
    mocks.post.mockResolvedValue({ claimOrder: 1 })
    mocks.width = 358
    mocks.online = true
    mocks.view.refresh.mockResolvedValue(undefined)
    mocks.cancel.mockResolvedValue(undefined)
    mocks.edit.mockResolvedValue(undefined)
    mocks.reorder.mockResolvedValue(undefined)
    mocks.view.data = {
        context: { leagueId: 'league', memberId: 'member', seasonId: 'season', seasonYear: 2027, weekNumber: 2, today: '2026-10-27', version: 1, stale: false },
        roster: [], picks: [], claims: [claim], avgMap: {}, avgStatsMap: {}, waiverPriority: 6, faabBalance: 100,
        slotPlan: { slots: [{ slotType: 'PG', slotCount: 1 }, { slotType: 'BE', slotCount: 19 }], assignments: {} },
        transactionState: memberTransactionState({ faabBalance: 100, weeklyAddLimit: 2, weeklyAddCount: 0 }), taxiExitPlayerIds: [],
    }
})
afterEach(async () => { await act(async () => screen?.unmount()); vi.useRealTimers() })

it.each([358, 1600])('keeps claims in the pill and out of the roster at width %s', async width => {
    mocks.width = width
    await act(async () => { screen = render(React.createElement(RosterScreen)) })
    expect(mocks.viewRead).toHaveBeenCalledWith(expect.objectContaining({ screen: 'roster', accountId: 'user', memberId: 'member', leagueId: 'league' }))
    expect(mocks.roster).not.toHaveBeenCalled()
    expect(mocks.claims).not.toHaveBeenCalled()
    expect(instancesOf('RosterClaimItem')).toHaveLength(0)
    const actions = React.Children.toArray(findMock(screen.baseElement, 'PageHeader').props.tabs.props.children)[1] as React.ReactElement<{ children: React.ReactNode }>
    const pill = React.Children.toArray(actions.props.children).find(child => React.isValidElement(child) && child.type === ClaimsPill) as React.ReactElement<{ count: number }>
    expect(pill.props.count).toBe(1)
})

it('keeps the Waivers copy and touch target sizes with the shared view', async () => {
    await act(async () => { screen = render(React.createElement(WaiversSection, { active: true, onFindPlayer: vi.fn() })) })
    expect(mocks.viewRead).toHaveBeenCalledWith(expect.objectContaining({ screen: 'roster', accountId: 'user', params: expect.objectContaining({ section: 'waivers' }) }), true)
    expect(mocks.claims).not.toHaveBeenCalled()
    const text = textHosts(screen.baseElement).map(node => node.textContent ?? '').join(' ')
    expect(text).toContain('Available FAAB $100')
    expect(text).toContain('Priority #6')
    expect(text).toContain('Next run ')
    expect(text).toContain('Pickups 0/2 this week')
    expect(text).not.toMatch(/Dropped players wait|Bids stay private|Higher bids go first|Claim order decides|Successful pickups|scoring week/)
    // Button's own target: the button class with its surface, or the inline target that holds it.
    const targets = pressables(screen.baseElement).filter(node => node.classList.contains('button') && (node.classList.contains('surface') || node.classList.contains('inlineTarget')))
    expect(targets.length).toBeGreaterThan(0)
    expect(targets).toHaveLength(instancesOf('Button').length)
    const { controlSize } = await import('@/constants/tokens')
    for (const target of targets) {
        expect(target.className).toMatch(/\b(sm|md|lg|inlineTarget)\b/)
        expect(Math.min(controlSize.button.sm.height, controlSize.button.md.height, controlSize.button.lg.height, controlSize.minTouch)).toBeGreaterThanOrEqual(44)
    }
    expect(targets.find(target => labelOf(target) === 'Find a player to claim')?.className).toContain('fullWidth')
})

it.each(['cancel', 'edit', 'reorder'])('refreshes the shared Waivers view after %s', async operation => {
    await act(async () => { screen = render(React.createElement(WaiversSection, { active: true, onFindPlayer: vi.fn() })) })
    const row = instanceOf('RosterClaimItem')
    await act(async () => {
        if (operation === 'cancel') row.props.onCancel('claim')
        if (operation === 'edit') await row.props.onEditBid(claim, 5)
        if (operation === 'reorder') row.props.onReorder('claim', 'up')
    })
    const mutation = operation === 'cancel' ? mocks.cancel : operation === 'edit' ? mocks.edit : mocks.reorder
    expect(mutation).toHaveBeenCalledOnce()
    expect(mutation.mock.calls[0].at(-1)).toBe('league')
    expect(mocks.view.refresh).toHaveBeenCalledExactlyOnceWith(true)
    expect(mocks.roster).not.toHaveBeenCalled()
    expect(mocks.claims).not.toHaveBeenCalled()
})

it('shows pending and finished Waivers claims without a history control', async () => {
    mocks.view.data!.claims = [claim, { ...claim, id: 'finished', playerName: 'Finished Player', status: 'failed_priority' }]
    await act(async () => { screen = render(React.createElement(WaiversSection, { active: true, onFindPlayer: vi.fn() })) })
    const text = screen.baseElement.textContent
    expect(text).toContain('Pending claims (1)')
    expect(text).toContain('Recent results')
    expect(text).toContain('Finished Player')
    expect(text).toContain('Failed: outbid')
    expect(instancesOf('RosterClaimItem')).toHaveLength(2)
    expect(findAllByLabel(screen.baseElement, 'Cancel claim for Player').length).toBeGreaterThan(0)
    expect(findAllByLabel(screen.baseElement, 'What happened?')).toHaveLength(0)
    expect(text).not.toContain('What happened?')
})

it('keeps offline claim actions available for the merged mutation queue', async () => {
    mocks.online = false
    await act(async () => { screen = render(React.createElement(WaiversSection, { active: true, onFindPlayer: vi.fn() })) })
    const row = instanceOf('RosterClaimItem')
    expect(row.props.cancellingId).toBeNull()
    expect(screen.baseElement.textContent).toContain('Offline. Changes stay pending until you reconnect.')
    await act(async () => { row.props.onCancel('claim') })
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith('claim', 'member', 'league')
    expect(mocks.view.refresh).toHaveBeenCalledExactlyOnceWith(true)
})

it('uses shared section borders around the pending heading and each claim', async () => {
    await act(async () => { screen = render(React.createElement(WaiversSection, { active: true, onFindPlayer: vi.fn() })) })
    const heading = findByLabel(screen.baseElement, 'Pending claims (1)')
    expect(heading.className).toContain('band')
    expect(heading.className).not.toContain('matchup')
    const cards = instancesOf('Card')
    const section = cards[[...screen.baseElement.querySelectorAll('.card')].findIndex(card => card.contains(heading))]
    expect(cards).toHaveLength(screen.baseElement.querySelectorAll('.card').length)
    expect(section.props).toMatchObject({ padding: 'none', elevated: 'none', style: { overflow: 'hidden' } })
    expect(instanceOf('RosterClaimItem')).toBeDefined()
    expect(elements(screen.baseElement).filter(node => node.classList.contains('claim'))).toHaveLength(1)
})

it('shows one lock in roster table player metadata', async () => {
    const { rosterPlayer } = await import('@/tests/helpers/fixtures')
    mocks.width = 1600
    mocks.view.data!.roster = [rosterPlayer({ assetLocks: [{ assetKind: 'player', assetId: 'player-a', sourceKind: 'trade', sourceId: 'hidden-id', reason: 'Locked by trade hidden-id. Resolve the trade.' }] })]
    await act(async () => { screen = render(React.createElement(RosterScreen)) })
    expect(findAllByLabel(screen.baseElement, 'Locked by a pending trade')).toHaveLength(1)
    expect(textHosts(screen.baseElement).map(node => typeof node.textContent === 'string' ? node.textContent : '').join(' ')).not.toContain('hidden-id')
})

it.each(['start', 'bench', null] as const)('shows the today pin on wide Roster rows: %s', async pin => {
    mocks.width = 1600
    mocks.view.data!.roster = [{
        id: 'roster', lineupPin: pin, acquired_via: 'draft', is_on_ir: false, is_on_taxi: false,
        players: { id: 'player', display_name: 'Player', nba_team: 'LAL', position: 'PG', eligible_positions: ['PG'],
            injury_status: null, nba_id: null, nba_draft_number: null, years_exp: 2 },
    }]
    await act(async () => { screen = render(React.createElement(RosterScreen)) })
    const labels = elements(screen.baseElement).map(labelOf)
    expect(labels.includes('Pinned to start')).toBe(pin === 'start')
    expect(labels.includes('Pinned to bench')).toBe(pin === 'bench')
})

it('shows processed result dates from processed_at with a process date fallback', async () => {
    mocks.view.data!.claims = [
        { ...claim, id: 'won', playerName: 'Won Player', status: 'succeeded', processedAt: '2026-12-06T20:00:00Z', processDate: '2026-12-08' },
        { ...claim, id: 'lost', playerName: 'Lost Player', status: 'failed_priority', processedAt: null, processDate: '2026-12-05', submittedAt: '2026-11-01' },
    ]
    await act(async () => { screen = render(React.createElement(WaiversSection, { active: true, onFindPlayer: vi.fn() })) })
    const statuses = textHosts(screen.baseElement)
        .map(node => node.textContent ?? '')
        .filter(text => text.startsWith('Succeeded') || text.startsWith('Failed'))
    expect(statuses).toEqual(['Succeeded · Dec 6', 'Failed: outbid · Dec 5'])
    expect(statuses.join(' ')).not.toContain('Nov')
})

it('hides pending claim edit and cancel controls and updates next run when league midnight passes', async () => {
    // 2026-10-11 00:00:00 America/Los_Angeles (PDT, UTC-7) is 2026-10-11T07:00:00Z.
    vi.setSystemTime(new Date('2026-10-11T06:59:59Z'))
    mocks.view.data!.claims = [{ ...claim, processDate: '2026-10-11' }]
    await act(async () => { screen = render(React.createElement(WaiversSection, { active: true, onFindPlayer: vi.fn() })) })
    expect(findAllByLabel(screen.baseElement, 'Edit claim and drop for Player')).toHaveLength(1)
    expect(findAllByLabel(screen.baseElement, 'Cancel claim for Player')).toHaveLength(1)
    expect(findAllByLabel(screen.baseElement, 'Save bid for Player')).toHaveLength(1)
    expect(screen.baseElement.textContent).toContain('Next run Sun, Oct 11 · 12:00 AM PT')

    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })

    expect(findAllByLabel(screen.baseElement, 'Edit claim and drop for Player')).toHaveLength(0)
    expect(findAllByLabel(screen.baseElement, 'Cancel claim for Player')).toHaveLength(0)
    expect(findAllByLabel(screen.baseElement, 'Save bid for Player')).toHaveLength(0)
    expect(findAllByLabel(screen.baseElement, 'Move Player claim up')).toHaveLength(0)
    expect(findAllByLabel(screen.baseElement, 'Move Player claim down')).toHaveLength(0)
    expect(screen.baseElement.textContent).toContain('Next run Mon, Oct 12 · 12:00 AM PT')
})
