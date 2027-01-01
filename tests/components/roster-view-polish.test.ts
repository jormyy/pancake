// @vitest-environment happy-dom
import { isSending } from '@/lib/sending'
import React from 'react'
import { act, fireEvent, render, type RenderResult } from '@testing-library/react'
import { FeedbackProvider } from '@/components/ui/feedback'
import { pendingMutations, replayMutations } from '@/lib/cache/mutation-queue'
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

const mocks = vi.hoisted(() => ({ roster: vi.fn(), claims: vi.fn(), post: vi.fn(), push: vi.fn(), league: 'league', viewRead: vi.fn(), width: 358, online: true,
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
    current: { id: 'member', team_name: 'Team' }, currentLeague: { id: mocks.league, status: 'active', waiver_mode: 'faab', timezone: 'America/Los_Angeles' }, loading: false,
}) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => mocks.online }))
vi.mock('@/hooks/use-draft-room-launcher', () => ({ useDraftRoomLauncher: () => ({ openDraftRoom: vi.fn() }) }))
vi.mock('@/lib/roster', () => ({ getRoster: mocks.roster, isIREligible: () => false }))
vi.mock('@/lib/trades', () => ({ getPicksForMember: async () => [] }))
vi.mock('@/lib/waivers', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/waivers')>(), getMyWaiverClaims: mocks.claims, getMyWaiverPriority: async () => 6,
}))
vi.mock('@/lib/cache/screen-cache', () => ({ refreshScreenVersions: vi.fn(), invalidateScreenViews: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'user' } } } }) } } }))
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
    vi.stubGlobal('fetch', mocks.post.mockImplementation(async () => Response.json({ ok: true })))
    mocks.league = 'league'
    mocks.width = 358
    mocks.online = true
    mocks.view.refresh.mockResolvedValue(undefined)
    mocks.view.data = {
        context: { leagueId: 'league', memberId: 'member', seasonId: 'season', seasonYear: 2027, weekNumber: 2, today: '2026-10-27', version: 1, stale: false },
        roster: [], picks: [], claims: [claim], avgMap: {}, avgStatsMap: {}, waiverPriority: 6, faabBalance: 100,
        slotPlan: { slots: [{ slotType: 'PG', slotCount: 1 }, { slotType: 'BE', slotCount: 19 }], assignments: {} },
        transactionState: memberTransactionState({ faabBalance: 100, weeklyAddLimit: 2, weeklyAddCount: 0 }), taxiExitPlayerIds: [],
    }
})
afterEach(async () => { await act(async () => screen?.unmount()); vi.unstubAllGlobals(); vi.useRealTimers() })

it.each([358, 1600])('keeps claims in the pill and out of the roster at width %s', async width => {
    mocks.width = width
    await act(async () => { screen = render(React.createElement(RosterScreen)) })
    // The dated fallback belongs to this member's Roster, not the separate Waivers read.
    expect(mocks.viewRead).toHaveBeenCalledWith(
        expect.objectContaining({ screen: 'roster', accountId: 'user', memberId: 'member', leagueId: 'league' }),
        true, expect.objectContaining({ savedDay: true }),
    )
    expect(mocks.roster).not.toHaveBeenCalled()
    expect(mocks.claims).not.toHaveBeenCalled()
    expect(instancesOf('RosterClaimItem')).toHaveLength(0)
    const actions = React.Children.toArray(findMock(screen.baseElement, 'PageHeader').props.tabs.props.children)[1] as React.ReactElement<{ children: React.ReactNode }>
    const pill = React.Children.toArray(actions.props.children).find(child => React.isValidElement(child) && child.type === ClaimsPill) as React.ReactElement<{ count: number }>
    expect(pill.props.count).toBe(1)
})

it('keeps the Waivers touch target sizes with the shared view', async () => {
    await act(async () => { screen = render(React.createElement(WaiversSection, { active: true, onFindPlayer: vi.fn() })) })
    expect(mocks.viewRead).toHaveBeenCalledWith(expect.objectContaining({ screen: 'roster', accountId: 'user', params: expect.objectContaining({ section: 'waivers' }) }), true)
    expect(mocks.claims).not.toHaveBeenCalled()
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

const waivers = (active = true) => React.createElement(
    FeedbackProvider, null, React.createElement(WaiversSection, { active, onFindPlayer: vi.fn() }),
)
const click = async (label: string) => act(async () => { fireEvent.click(screen.getByLabelText(label)) })

it('queues nothing offline until the named cancellation is confirmed and sends it once on reconnect', async () => {
    mocks.online = false
    vi.stubGlobal('navigator', { onLine: false })
    await act(async () => { screen = render(waivers()) })
    expect(screen.baseElement.textContent).toContain('Offline. Changes stay pending until you reconnect.')
    await click('Cancel claim for Player')
    expect(pendingMutations()).toHaveLength(0)
    expect(screen.baseElement.textContent).toMatch(/Cancel claim for Player\?.*reconnect.*place.*cutoff/s)
    await click('Keep claim')
    expect(pendingMutations()).toHaveLength(0)
    expect(mocks.view.refresh).not.toHaveBeenCalled()
    await click('Cancel claim for Player')
    await click('Cancel claim')
    expect(pendingMutations()).toMatchObject([{ path: '/waivers/claims/claim/cancel', leagueId: 'league', memberId: 'member', status: 'pending' }])
    expect(mocks.post).not.toHaveBeenCalled()
    expect(isSending(instanceOf('RosterClaimItem').props.cancellingId, 'claim')).toBe(true)
    vi.stubGlobal('navigator', { onLine: true })
    await act(async () => { await replayMutations() })
    expect(mocks.post).toHaveBeenCalledOnce()
    expect(pendingMutations()).toHaveLength(0)
    expect(mocks.view.refresh).toHaveBeenCalledExactlyOnceWith(true)
})

it.each(['league round trip', 'hidden panel', 'changed bid', 'changed process date', 'cutoff'])('sends a late cancellation or says why not after a %s', async change => {
    const { showAlert } = await import('@/lib/alert')
    vi.mocked(showAlert).mockClear()
    await act(async () => { screen = render(waivers()) })
    await click('Cancel claim for Player')
    expect(mocks.post).not.toHaveBeenCalled()
    if (change === 'league round trip') {
        mocks.league = 'other'
        screen.rerender(waivers())
        mocks.league = 'league'
    }
    if (change === 'changed bid') mocks.view.data = { ...mocks.view.data!, claims: [{ ...claim, bidAmount: 25 }] }
    if (change === 'changed process date') mocks.view.data = { ...mocks.view.data!, claims: [{ ...claim, processDate: '2099-10-29' }] }
    screen.rerender(waivers(change !== 'hidden panel'))
    if (change === 'cutoff') vi.setSystemTime(new Date('2099-10-28T07:00:00Z'))
    await click('Cancel claim')
    const sent = change === 'hidden panel' || change === 'changed bid'
    expect(mocks.post).toHaveBeenCalledTimes(sent ? 1 : 0)
    expect(showAlert).toHaveBeenCalledTimes(sent ? 0 : 1)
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
    const lock = findByLabel(screen.baseElement, 'Locked by a pending trade')
    expect(lock.parentElement!.closest('button')).toBeNull()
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
