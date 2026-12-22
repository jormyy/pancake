import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RosterScreen from '@/components/screens/tabs/roster'
import type { RosterPlayer } from '@/lib/roster'
import { subscribeToTableChanges } from '@/lib/realtime'
import { setLeagueChangesConnected } from '@/lib/league-changes'
import { activateRosterPlayerWithOverflow, toggleIR, toggleTaxi } from '@/lib/roster'
import { getRosterStatusChangeLockMessage } from '@/lib/roster-locks'
import { confirmAction, showAlert } from '@/lib/alert'

type ListProps = {
    data: unknown[]
    renderItem: (info: { item: unknown; index: number }) => React.ReactNode
    keyExtractor: (item: unknown) => string
    ListHeaderComponent?: React.ReactNode
}

const mocks = vi.hoisted(() => ({
    focusData: {
        data: null as null | Record<string, unknown>,
        loading: false,
        error: null,
        refresh: vi.fn(),
    },
    push: vi.fn(),
    online: true, eligible: false, usableWidth: 358,
    memberId: 'member-a',
    league: { id: 'league-a', roster_size: 20, ir_slots: 2, taxi_slots: 2, status: 'active', waiver_mode: 'rolling' },
}))

vi.mock('@expo/vector-icons/MaterialIcons', () => ({ default: 'MaterialIcons' }))
vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (options: Record<string, unknown>) => options.web ?? options.default },
    View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView',
    StyleSheet: { create: (styles: unknown) => styles },
}))
vi.mock('@shopify/flash-list', async () => {
    const { createElement, Fragment, forwardRef } = await import('react')
    return {
        FlashList: forwardRef(function FlashList({ data, renderItem, keyExtractor, ListHeaderComponent }: ListProps, _ref) {
            return createElement('FlashList', null, ListHeaderComponent ?? null,
                data.map((item, index) => createElement(Fragment, { key: keyExtractor(item) }, renderItem({ item, index }))))
        }),
    }
})
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }))
vi.mock('expo-router', () => ({ useRouter: () => ({ push: mocks.push, setParams: vi.fn() }), useLocalSearchParams: () => ({}) }))
vi.mock('expo-haptics', () => ({ impactAsync: vi.fn(), ImpactFeedbackStyle: { Medium: 'Medium' } }))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn(), confirmAction: vi.fn() }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user-a' } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        current: { id: mocks.memberId, team_name: 'Team A' },
        currentLeague: mocks.league,
        loading: false,
        membershipStatus: 'available',
    }),
}))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => mocks.online }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ ...mocks.focusData,
    data: mocks.focusData.data ? { ...mocks.focusData.data, avgMap: {}, avgStatsMap: {} } : undefined,
}) }))
vi.mock('@/hooks/use-focus-async-data', () => ({ useFocusAsyncData: () => mocks.focusData }))
vi.mock('@/hooks/use-draft-room-launcher', () => ({ useDraftRoomLauncher: () => ({ openDraftRoom: vi.fn() }) }))
vi.mock('@/lib/roster', () => ({
    getRoster: vi.fn(), toggleIR: vi.fn(), toggleTaxi: vi.fn(), dropPlayer: vi.fn(), isIREligible: () => mocks.eligible,
    activateRosterPlayerWithOverflow: vi.fn(),
}))
vi.mock('@/lib/trades', () => ({ getPicksForMember: vi.fn() }))
vi.mock('@/lib/waivers', () => ({
    getMyWaiverClaims: vi.fn(), cancelWaiverClaim: vi.fn(), editWaiverClaim: vi.fn(),
    reorderWaiverClaim: vi.fn(), getMyWaiverPriority: vi.fn(),
}))
vi.mock('@/lib/roster-stats', () => ({ EMPTY_AVG_MAP: new Map(), EMPTY_STATS_MAP: new Map(), getRosterStatsMaps: vi.fn() }))
vi.mock('@/lib/roster-locks', () => ({ getRosterStatusChangeLockMessage: vi.fn() }))
vi.mock('@/lib/persistent-cache', () => ({ readPersistentCache: () => null, writePersistentCache: vi.fn() }))
vi.mock('@/lib/realtime', () => ({
    debounceRealtimeRefresh: () => ({ trigger: vi.fn(), cancel: vi.fn() }),
    reportRealtimeCleanup: vi.fn(), subscribeToTableChanges: vi.fn(), unsubscribeFromTableChanges: vi.fn(),
}))
vi.mock('@/lib/lineup', () => ({ getRosterSlotPlan: vi.fn() }))
vi.mock('@/lib/shared/season', () => ({ getActiveSeasonId: vi.fn(), invalidateSeasonCache: vi.fn() }))
vi.mock('@/lib/shared/dates', () => ({ todayET: () => '2026-10-17' }))
vi.mock('@/lib/league', () => ({ isTradingClosed: () => false }))
vi.mock('@/lib/format', () => ({
    countLabel: (count: number, noun: string) => `${count} ${noun}`,
    formatAvgPoints: String, formatPoints: String, formatStat: String,
    playerHeadshotUrl: () => null,
}))
vi.mock('@/components/EmptyState', () => ({ EmptyState: 'EmptyState', StatusEmptyState: 'StatusEmptyState' }))
vi.mock('@/components/NoLeagueState', () => ({ NoLeagueState: 'NoLeagueState' }))
vi.mock('@/components/ui', () => ({
    Button: 'Button', ErrorBanner: 'ErrorBanner', LoadingState: 'LoadingState', Page: 'Page', PageHeader: 'PageHeader',
    usePageMetrics: () => ({ padX: 16, usableWidth: mocks.usableWidth }),
}))
vi.mock('@/components/roster/RosterItems', () => ({
    ROSTER_SLOT_TAG_WIDTH: 52, RosterClaimItem: 'RosterClaimItem', RosterPickItem: 'RosterPickItem',
    RosterPlayerItem: 'RosterPlayerItem', RosterSectionBand: 'RosterSectionBand', RosterSlotTag: 'RosterSlotTag',
    TaxiPlayerItem: 'TaxiPlayerItem',
}))
vi.mock('@/components/roster/RosterPlayerSheet', () => ({ RosterPlayerSheet: 'RosterPlayerSheet' }))
vi.mock('@/components/roster/RosterTrimBanner', () => ({ RosterTrimBanner: 'RosterTrimBanner' }))
vi.mock('@/components/ActivationOverflowModal', () => ({ ActivationOverflowModal: 'ActivationOverflowModal' }))
vi.mock('@/components/IRSwapModal', () => ({ IRSwapModal: 'IRSwapModal' }))
vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))

vi.mock('@/components/IRResolutionModal', () => ({ IRResolutionModal: 'IRResolutionModal' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SLOT_PLAN = { slots: [{ slotType: 'UTIL', slotCount: 2 }, { slotType: 'PG', slotCount: 1 }, { slotType: 'BE', slotCount: 17 }], assignments: {} as Record<string, string> }

function rosterData(roster: RosterPlayer[], assignments: Record<string, string> = {}) {
    return { roster, picks: [], claims: [], avgMap: new Map(), avgStatsMap: new Map(), waiverPriority: null, slotPlan: { ...SLOT_PLAN, assignments } }
}

function slotTags(screen: ReactTestRenderer) {
    return screen.root.findAllByType('RosterSlotTag' as never).map((node) => node.props.slotType)
}

function emptySlotCounts(screen: ReactTestRenderer) {
    const counts: Record<string, number> = {}
    for (const node of screen.root.findAllByType('Text' as never)) {
        const text = node.props.children
        if (typeof text === 'string' && /^Empty \w+ slot$/.test(text)) counts[text] = (counts[text] ?? 0) + 1
    }
    return counts
}

describe('roster empty slots', () => {
    let screen: ReactTestRenderer

    beforeEach(() => {
        vi.clearAllMocks()
        mocks.online = true
        mocks.eligible = false
        mocks.usableWidth = 358
        mocks.memberId = 'member-a'
        vi.mocked(getRosterStatusChangeLockMessage).mockResolvedValue(null)
        vi.mocked(activateRosterPlayerWithOverflow).mockResolvedValue(undefined)
        vi.mocked(subscribeToTableChanges).mockClear()
        mocks.focusData.refresh.mockReset()
        mocks.league = { id: 'league-a', roster_size: 20, ir_slots: 2, taxi_slots: 2, status: 'active', waiver_mode: 'rolling' }
        mocks.focusData.loading = false
        mocks.focusData.data = rosterData([])
    })

    afterEach(() => {
        act(() => screen.unmount())
        setLeagueChangesConnected('league-a', false)
        vi.useRealTimers()
    })

    it.each([358, 1600])('keeps offseason activation and permits IR repair while over the active limit at width %s', async width => {
        mocks.eligible = true
        mocks.usableWidth = width
        mocks.league.status = 'offseason'
        mocks.league.roster_size = 1
        const active = { id: 'active', is_on_ir: false, is_on_taxi: false,
            players: { id: 'active-player', display_name: 'Active', eligible_positions: ['PG'], injury_status: 'Out' } } as RosterPlayer
        const reserve = { ...active, id: 'reserve', is_on_ir: true, players: { ...active.players, id: 'reserve-player', display_name: 'Reserve' } }
        mocks.focusData.data = rosterData([active, { ...active, id: 'extra' }, reserve])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        expect(screen.root.findByType('RosterTrimBanner' as React.ElementType).props.irAvailable).toBe(true)
        if (width === 358) {
            const rows = screen.root.findAllByType('RosterPlayerItem' as React.ElementType)
            expect(rows.find(row => row.props.item.id === 'active')!.props.allowIR).toBe(false)
            await act(async () => rows.find(row => row.props.item.id === 'active')!.props.onPress(active))
        } else {
            expect(screen.root.findAllByProps({ accessibilityLabel: 'Move to IR Active' })).toHaveLength(0)
            expect(screen.root.findAllByProps({ accessibilityLabel: 'Activate Reserve' })).toHaveLength(1)
            await act(async () => screen.root.findAllByProps({ accessibilityLabel: 'Open Active' })[0].props.onPress())
        }
        expect(screen.root.findByType('RosterPlayerSheet' as React.ElementType).props.actions.some((action: { label: string }) => action.label === 'Move to IR')).toBe(false)
    })

    const summaryActions = () => {
        const summary = React.Children.toArray(screen.root.findByType('PageHeader' as React.ElementType).props.tabs.props.children)
        return React.Children.toArray((summary[1] as React.ReactElement<{ children: React.ReactNode }>).props.children)
    }

    it('keeps the pending claims jump target at least 44px high', async () => {
        mocks.focusData.data = { ...rosterData([]), claims: [{ id: 'claim', status: 'pending' }] }
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        const pill = summaryActions()[0] as React.ReactElement<{ count: number }>
        expect(pill.props.count).toBe(1)
        let pillScreen!: ReactTestRenderer
        await act(async () => { pillScreen = create(pill) })
        const target = pillScreen.root.findByProps({ accessibilityLabel: '1 pending claims, open Waivers' })
        expect([target.props.style].flat().some((style: { minHeight?: number }) => (style?.minHeight ?? 0) >= 44)).toBe(true)
        await act(async () => pillScreen.unmount())
    })

    const ownRoster = () => ({
        ...rosterData([{ id: 'roster', is_on_ir: false, is_on_taxi: false, players: { id: 'player', display_name: 'Player', position: 'PG', eligible_positions: ['PG'], years_exp: 1 } } as RosterPlayer]),
        context: { seasonId: 'season-a' },
    })
    it('opens the lineup editor, where pins are set, from the lineup row', async () => {
        mocks.focusData.data = ownRoster()
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        const edit = summaryActions()[0] as React.ReactElement<{ title: string; onPress: () => void }>
        expect(edit.props).toMatchObject({ title: 'Edit lineup', accessibilityLabel: 'Edit lineup and pins' })
        await act(async () => edit.props.onPress())
        expect(mocks.push).toHaveBeenCalledWith('/(modals)/lineup')
    })

    it('puts Edit lineup just left of Waivers in the summary row', async () => {
        mocks.focusData.data = ownRoster()
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        expect(screen.root.findByType('PageHeader' as React.ElementType).props.actions).toBeUndefined()
        const labels = summaryActions().map(child => React.isValidElement<{ accessibilityLabel?: string; count?: number }>(child) ? child.props.accessibilityLabel ?? `pill:${child.props.count}` : null)
        expect(labels).toEqual(['Edit lineup and pins', 'pill:0'])
        expect(screen.root.findAll(node => node.props.accessibilityLabel === 'Auto-set lineup')).toHaveLength(0)
    })

    it('keeps every active, IR and taxi slot visible when the roster is completely empty', () => {
        act(() => { screen = create(React.createElement(RosterScreen)) })

        expect(emptySlotCounts(screen)).toEqual({
            'Empty PG slot': 1, 'Empty UTIL slot': 2, 'Empty bench slot': 17, 'Empty IR slot': 2, 'Empty taxi slot': 2,
        })
        expect(slotTags(screen)).toEqual(['PG', 'UTIL', 'UTIL', ...Array(17).fill('BE'), 'IR', 'IR', 'TX', 'TX'])
        const prompt = screen.root.findByType('EmptyState' as never)
        expect(prompt.props).toMatchObject({ message: 'Your roster is empty', actionLabel: 'Browse Players' })
        act(() => prompt.props.onAction())
        expect(mocks.push).toHaveBeenCalledWith('/players')
    })

    it.each([
        ['ir', 'drop'], ['ir', 'ir'], ['taxi', 'drop'], ['taxi', 'ir'],
    ] as const)('activates from %s by making room with %s in one roster change', async (source, action) => {
        mocks.league.roster_size = 1
        const reserve = { id: 'reserve', is_on_ir: source === 'ir', is_on_taxi: source === 'taxi',
            players: { id: 'reserve-player', display_name: 'Reserve', eligible_positions: ['PG'] } } as RosterPlayer
        const active = { id: 'active', is_on_ir: false, is_on_taxi: false,
            players: { id: 'active-player', display_name: 'Active', eligible_positions: ['PG'] } } as RosterPlayer
        mocks.focusData.data = rosterData([active, reserve])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        const row = screen.root.findAllByType((source === 'ir' ? 'RosterPlayerItem' : 'TaxiPlayerItem') as React.ElementType)
            .find(node => node.props.item.id === 'reserve')!
        await act(async () => row.props[source === 'ir' ? 'onToggleIR' : 'onToggleTaxi'](reserve))
        const picker = () => screen.root.findByType('ActivationOverflowModal' as React.ElementType)
        expect(picker().props.pending).toMatchObject({ rosterPlayerId: 'reserve', source })
        expect(picker().props.myLineup.bench.map((player: { rosterPlayerId: string }) => player.rosterPlayerId)).toEqual(['active'])
        expect(activateRosterPlayerWithOverflow).not.toHaveBeenCalled()
        vi.mocked(getRosterStatusChangeLockMessage).mockClear()
        await act(async () => picker().props[action === 'drop' ? 'onDrop' : 'onMoveToIR']('active'))
        expect(activateRosterPlayerWithOverflow).not.toHaveBeenCalled()
        expect(confirmAction).toHaveBeenCalledOnce()
        const confirmation = vi.mocked(confirmAction).mock.calls[0]
        expect(confirmation[1]).toContain('Active')
        expect(confirmation[1]).toContain('Reserve')
        if (source === 'taxi') expect(confirmation[1]).toContain('cannot return to your team’s taxi')
        await act(async () => confirmation[2]())
        expect(getRosterStatusChangeLockMessage).toHaveBeenCalledExactlyOnceWith(active)
        expect(activateRosterPlayerWithOverflow).toHaveBeenCalledExactlyOnceWith('reserve', source, 'active', action)
        expect(toggleIR).not.toHaveBeenCalled()
        expect(toggleTaxi).not.toHaveBeenCalled()
        expect(mocks.focusData.refresh).toHaveBeenCalledOnce()
        expect(picker().props.pending).toBeNull()
    })

    it('explains the waiver run when confirming a drop', async () => {
        const player = { id: 'active', is_on_ir: false, is_on_taxi: false,
            players: { id: 'active-player', display_name: 'Active', eligible_positions: ['PG'] } } as RosterPlayer
        mocks.focusData.data = rosterData([player])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        await act(async () => screen.root.findByType('RosterPlayerItem' as React.ElementType).props.onLongPress(player))
        expect(confirmAction).toHaveBeenCalledWith('Drop Active?', 'They will stay on waivers until the first league-local midnight after 48 hours.', expect.any(Function), 'Drop')
    })

    it.each(['active', 'offseason'])('uses real IR occupancy and blocks offseason IR moves in %s', async status => {
        mocks.league.status = status
        mocks.league.ir_slots = 1
        const reserve = { id: 'injured', is_on_ir: true, is_on_taxi: false,
            players: { id: 'injured-player', display_name: 'Injured', eligible_positions: ['PG'] } } as RosterPlayer
        mocks.focusData.data = rosterData([reserve])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        const picker = screen.root.findByType('ActivationOverflowModal' as React.ElementType)
        expect.soft(picker.props.myLineup.ir.map((player: { rosterPlayerId: string }) => player.rosterPlayerId)).toEqual(['injured'])
        expect(picker.props.irSlots).toBe(1)
        expect(picker.props.allowIR).toBe(status !== 'offseason')
    })

    it('keeps the activation choice open if a selected player becomes locked', async () => {
        mocks.league.roster_size = 1
        const reserve = { id: 'reserve', is_on_ir: true, is_on_taxi: false,
            players: { id: 'reserve-player', display_name: 'Reserve', eligible_positions: ['PG'] } } as RosterPlayer
        const active = { id: 'active', is_on_ir: false, is_on_taxi: false,
            players: { id: 'active-player', display_name: 'Active', eligible_positions: ['PG'] } } as RosterPlayer
        mocks.focusData.data = rosterData([active, reserve])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        const row = screen.root.findAllByType('RosterPlayerItem' as React.ElementType).find(node => node.props.item.id === 'reserve')!
        await act(async () => row.props.onToggleIR(reserve))
        vi.mocked(getRosterStatusChangeLockMessage).mockImplementation(async item => item?.id === 'active' ? 'The game has started.' : null)
        const picker = () => screen.root.findByType('ActivationOverflowModal' as React.ElementType)
        await act(async () => picker().props.onDrop('active'))
        await act(async () => vi.mocked(confirmAction).mock.calls[0]?.[2]())
        expect(activateRosterPlayerWithOverflow).not.toHaveBeenCalled()
        expect(showAlert).toHaveBeenCalledWith('Roster locked', 'The game has started.')
        expect(picker().props.pending).not.toBeNull()
        await act(async () => picker().props.onCancel())
        expect(picker().props.pending).toBeNull()
    })

    it('does not activate after leaving the roster during the final lock check', async () => {
        mocks.league.roster_size = 1
        const reserve = { id: 'reserve', is_on_ir: true, is_on_taxi: false,
            players: { id: 'reserve-player', display_name: 'Reserve', eligible_positions: ['PG'] } } as RosterPlayer
        const active = { id: 'active', is_on_ir: false, is_on_taxi: false,
            players: { id: 'active-player', display_name: 'Active', eligible_positions: ['PG'] } } as RosterPlayer
        mocks.focusData.data = rosterData([active, reserve])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        const row = screen.root.findAllByType('RosterPlayerItem' as React.ElementType).find(node => node.props.item.id === 'reserve')!
        await act(async () => row.props.onToggleIR(reserve))
        let release!: (value: null) => void
        vi.mocked(getRosterStatusChangeLockMessage).mockImplementation(async item => item?.id === 'active'
            ? new Promise<null>(resolve => { release = resolve }) : null)
        const picker = screen.root.findByType('ActivationOverflowModal' as React.ElementType)
        await act(async () => picker.props.onDrop('active'))
        await act(async () => { void vi.mocked(confirmAction).mock.calls[0]?.[2]() })
        await act(async () => screen.unmount())
        await act(async () => release(null))
        expect(activateRosterPlayerWithOverflow).not.toHaveBeenCalled()
    })

    const reserveOn = (source: 'ir' | 'taxi') => ({ id: 'reserve', is_on_ir: source === 'ir', is_on_taxi: source === 'taxi',
        players: { id: 'reserve-player', display_name: 'Reserve', eligible_positions: ['PG'] } }) as RosterPlayer
    const reserveRow = (source: 'ir' | 'taxi') => screen.root.findAllByType((source === 'ir' ? 'RosterPlayerItem' : 'TaxiPlayerItem') as React.ElementType)
        .find(node => node.props.item.id === 'reserve')!
    const toggle = (source: 'ir' | 'taxi') => reserveRow(source).props[source === 'ir' ? 'onToggleIR' : 'onToggleTaxi'](reserveOn(source))
    const changeLimits = async (rosterSize: number | undefined) => {
        mocks.league = { ...mocks.league, roster_size: rosterSize as number }
        await act(async () => screen.update(React.createElement(RosterScreen)))
    }

    it.each([
        ['ir', undefined, 'Roster settings loading'], ['ir', 21, 'Roster settings changed'],
        ['taxi', undefined, 'Roster settings loading'], ['taxi', 21, 'Roster settings changed'],
    ] as const)('does not activate from %s when limits become %s before confirmation', async (source, rosterSize, title) => {
        mocks.focusData.data = rosterData([reserveOn(source)])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        await act(async () => toggle(source))
        expect(confirmAction).toHaveBeenCalledOnce()
        await changeLimits(rosterSize)
        await act(async () => vi.mocked(confirmAction).mock.calls[0][2]())
        expect(toggleIR).not.toHaveBeenCalled()
        expect(toggleTaxi).not.toHaveBeenCalled()
        expect(showAlert).toHaveBeenCalledWith(title, expect.any(String))
    })

    it.each(['ir', 'taxi'] as const)('activates from %s when confirmed with unchanged limits', async source => {
        mocks.focusData.data = rosterData([reserveOn(source)])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        await act(async () => toggle(source))
        await act(async () => screen.update(React.createElement(RosterScreen)))
        await act(async () => vi.mocked(confirmAction).mock.calls[0][2]())
        if (source === 'ir') expect(toggleIR).toHaveBeenCalledExactlyOnceWith('reserve', false)
        else expect(toggleTaxi).toHaveBeenCalledExactlyOnceWith('reserve', false)
        expect(showAlert).not.toHaveBeenCalled()
    })

    it.each(['ir', 'taxi'] as const)('does not ask to activate from %s when limits disappear during the lock check', async source => {
        mocks.focusData.data = rosterData([reserveOn(source)])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        let release!: (value: null) => void
        vi.mocked(getRosterStatusChangeLockMessage).mockImplementation(() => new Promise<null>(resolve => { release = resolve }))
        let pending!: Promise<unknown>
        await act(async () => { pending = toggle(source) })
        await changeLimits(undefined)
        await act(async () => { release(null); await pending })
        expect(confirmAction).not.toHaveBeenCalled()
        expect(showAlert).toHaveBeenCalledWith('Roster settings loading', expect.any(String))
    })

    const overflowSetup = (source: 'ir' | 'taxi') => {
        mocks.league.roster_size = 1
        const active = { id: 'active', is_on_ir: false, is_on_taxi: false,
            players: { id: 'active-player', display_name: 'Active', eligible_positions: ['PG'] } } as RosterPlayer
        mocks.focusData.data = rosterData([active, reserveOn(source)])
    }
    const overflowPicker = () => screen.root.findByType('ActivationOverflowModal' as React.ElementType)

    it.each([
        ['ir', 2, 'Roster settings changed'], ['ir', undefined, 'Roster settings loading'],
        ['taxi', 2, 'Roster settings changed'], ['taxi', undefined, 'Roster settings loading'],
    ] as const)('does not activate from %s when limits become %s at the overflow chooser', async (source, rosterSize, title) => {
        overflowSetup(source)
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        await act(async () => toggle(source))
        await changeLimits(rosterSize)
        await act(async () => overflowPicker().props.onDrop('active'))
        expect(confirmAction).not.toHaveBeenCalled()
        expect(activateRosterPlayerWithOverflow).not.toHaveBeenCalled()
        expect(showAlert).toHaveBeenCalledWith(title, expect.any(String))
        expect(overflowPicker().props.pending).toBeNull()
    })

    it.each([
        ['ir', 2, 'Roster settings changed'], ['ir', undefined, 'Roster settings loading'],
        ['taxi', 2, 'Roster settings changed'], ['taxi', undefined, 'Roster settings loading'],
    ] as const)('does not activate from %s when limits become %s at the overflow confirmation', async (source, rosterSize, title) => {
        overflowSetup(source)
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        await act(async () => toggle(source))
        await act(async () => overflowPicker().props.onDrop('active'))
        expect(confirmAction).toHaveBeenCalledOnce()
        await changeLimits(rosterSize)
        await act(async () => vi.mocked(confirmAction).mock.calls[0][2]())
        expect(activateRosterPlayerWithOverflow).not.toHaveBeenCalled()
        expect(showAlert).toHaveBeenCalledWith(title, expect.any(String))
        expect(overflowPicker().props.pending).toBeNull()
    })

    it.each([
        ['ir', 2, 'Roster settings changed'], ['ir', undefined, 'Roster settings loading'],
        ['taxi', 2, 'Roster settings changed'], ['taxi', undefined, 'Roster settings loading'],
    ] as const)('does not activate from %s when limits become %s during the overflow lock check', async (source, rosterSize, title) => {
        overflowSetup(source)
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        await act(async () => toggle(source))
        let release!: (value: null) => void
        vi.mocked(getRosterStatusChangeLockMessage).mockImplementation(() => new Promise<null>(resolve => { release = resolve }))
        await act(async () => overflowPicker().props.onDrop('active'))
        const confirm = vi.mocked(confirmAction).mock.calls[0][2] as () => Promise<unknown>
        let pending!: Promise<unknown>
        await act(async () => { pending = confirm() })
        await changeLimits(rosterSize)
        await act(async () => { release(null); await pending })
        expect(activateRosterPlayerWithOverflow).not.toHaveBeenCalled()
        expect(showAlert).toHaveBeenCalledWith(title, expect.any(String))
        expect(overflowPicker().props.pending).toBeNull()
    })

    it('does not activate after an owner switch during the overflow lock check', async () => {
        overflowSetup('ir')
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        await act(async () => toggle('ir'))
        let release!: (value: null) => void
        vi.mocked(getRosterStatusChangeLockMessage).mockImplementation(() => new Promise<null>(resolve => { release = resolve }))
        await act(async () => overflowPicker().props.onDrop('active'))
        const confirm = vi.mocked(confirmAction).mock.calls[0][2] as () => Promise<unknown>
        let pending!: Promise<unknown>
        await act(async () => { pending = confirm() })
        mocks.memberId = 'member-b'
        await act(async () => screen.update(React.createElement(RosterScreen)))
        await act(async () => { release(null); await pending })
        expect(activateRosterPlayerWithOverflow).not.toHaveBeenCalled()
    })

    it('reports an offline overflow choice without sending or opening confirmation', async () => {
        mocks.league.roster_size = 1
        const reserve = { id: 'reserve', is_on_ir: true, is_on_taxi: false,
            players: { id: 'reserve-player', display_name: 'Reserve', eligible_positions: ['PG'] } } as RosterPlayer
        const active = { id: 'active', is_on_ir: false, is_on_taxi: false,
            players: { id: 'active-player', display_name: 'Active', eligible_positions: ['PG'] } } as RosterPlayer
        mocks.focusData.data = rosterData([active, reserve])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        const row = screen.root.findAllByType('RosterPlayerItem' as React.ElementType).find(node => node.props.item.id === 'reserve')!
        await act(async () => row.props.onToggleIR(reserve))
        mocks.online = false
        await act(async () => screen.update(React.createElement(RosterScreen)))
        await act(async () => screen.root.findByType('ActivationOverflowModal' as React.ElementType).props.onDrop('active'))
        expect(showAlert).toHaveBeenCalledWith('Offline', expect.stringContaining('connection'))
        expect(confirmAction).not.toHaveBeenCalled()
        expect(activateRosterPlayerWithOverflow).not.toHaveBeenCalled()
    })

    it('labels starters by their lineup slot and keeps unassigned players on the bench', () => {
        const player = (id: string) => ({
            id: `roster-${id}`, is_on_ir: false, is_on_taxi: false, acquired_via: 'draft',
            players: { id, display_name: `Player ${id}`, position: 'PG', eligible_positions: ['PG'],
                nba_team: 'BOS', injury_status: null, nba_id: null, nba_draft_number: null, years_exp: 1 },
        }) as RosterPlayer
        mocks.focusData.data = rosterData([player('one'), player('two')], { one: 'UTIL' })
        act(() => { screen = create(React.createElement(RosterScreen)) })

        const rows = screen.root.findAllByType('RosterPlayerItem' as never).map((node) => [node.props.item.players.id, node.props.slotType])
        expect(rows).toEqual([['one', 'UTIL'], ['two', 'BE']])
        expect(emptySlotCounts(screen)).toEqual({
            'Empty PG slot': 1, 'Empty UTIL slot': 1, 'Empty bench slot': 16, 'Empty IR slot': 2, 'Empty taxi slot': 2,
        })
        const bands = screen.root.findAllByType('RosterSectionBand' as React.ElementType).map((node) => node.props.label)
        expect(bands.slice(0, 2)).toEqual(['Starters', 'Bench'])
        expect(screen.root.findAllByType('EmptyState' as never)).toHaveLength(0)
    })

    it('does not flash empty slots while the first roster load is pending', () => {
        mocks.focusData.loading = true
        mocks.focusData.data = null
        act(() => { screen = create(React.createElement(RosterScreen)) })

        expect(emptySlotCounts(screen)).toEqual({})
    })
    it('omits empty zero-capacity roster sections', () => {
        mocks.league.roster_size = 0
        mocks.league.ir_slots = 0
        mocks.league.taxi_slots = 0
        mocks.focusData.data = { ...rosterData([]), slotPlan: { slots: [], assignments: {} } }
        act(() => { screen = create(React.createElement(RosterScreen)) })
        expect(emptySlotCounts(screen)).toEqual({})
        expect(screen.root.findAllByType('RosterSectionBand' as React.ElementType).filter((node) => ['Starters', 'Bench', 'Injured reserve', 'Taxi squad'].includes(node.props.label))).toHaveLength(0)
    })

    it('opens IRSwapModal when moving an injured active player to a full IR and swaps atomically', async () => {
        mocks.eligible = true
        mocks.league.roster_size = 1
        mocks.league.ir_slots = 1
        const injured = { id: 'injured', is_on_ir: false, is_on_taxi: false,
            players: { id: 'injured-p', display_name: 'Jimmy Butler', eligible_positions: ['SF'], injury_status: 'Out' } } as RosterPlayer
        const irOccupant = { id: 'ir-1', is_on_ir: true, is_on_taxi: false,
            players: { id: 'ir-p', display_name: 'Alex Caruso', eligible_positions: ['PG'], injury_status: null } } as RosterPlayer
        mocks.focusData.data = rosterData([injured, irOccupant])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })

        const row = screen.root.findAllByType('RosterPlayerItem' as React.ElementType)
            .find(node => node.props.item.id === 'injured')!
        await act(async () => row.props.onToggleIR(injured))

        const swapModal = () => screen.root.findByType('IRSwapModal' as React.ElementType)
        expect(swapModal().props.injuredPlayer?.id).toBe('injured')
        expect(swapModal().props.irPlayers.map((p: RosterPlayer) => p.id)).toEqual(['ir-1'])
        expect(showAlert).not.toHaveBeenCalled()

        vi.mocked(getRosterStatusChangeLockMessage).mockClear()
        await act(async () => swapModal().props.onSwap('ir-1'))
        expect(confirmAction).toHaveBeenCalledOnce()
        expect(vi.mocked(confirmAction).mock.calls[0][1]).toContain('Jimmy Butler')
        expect(vi.mocked(confirmAction).mock.calls[0][1]).toContain('Alex Caruso')
        await act(async () => vi.mocked(confirmAction).mock.calls[0][2]())
        expect(getRosterStatusChangeLockMessage).toHaveBeenCalledWith(injured)
        expect(getRosterStatusChangeLockMessage).toHaveBeenCalledWith(irOccupant)
        expect(activateRosterPlayerWithOverflow).toHaveBeenCalledExactlyOnceWith('ir-1', 'ir', 'injured', 'ir')
        expect(mocks.focusData.refresh).toHaveBeenCalledOnce()
        expect(swapModal().props.injuredPlayer).toBeNull()
    })

    it('refuses bench-to-IR swap when active roster exceeds rosterSize', async () => {
        mocks.eligible = true
        mocks.league.roster_size = 1
        mocks.league.ir_slots = 1
        const injured = { id: 'injured', is_on_ir: false, is_on_taxi: false,
            players: { id: 'injured-p', display_name: 'Jimmy Butler', eligible_positions: ['SF'], injury_status: 'Out' } } as RosterPlayer
        const extra = { id: 'extra', is_on_ir: false, is_on_taxi: false,
            players: { id: 'extra-p', display_name: 'Extra', eligible_positions: ['PG'], injury_status: null } } as RosterPlayer
        const irOccupant = { id: 'ir-1', is_on_ir: true, is_on_taxi: false,
            players: { id: 'ir-p', display_name: 'Alex Caruso', eligible_positions: ['PG'], injury_status: null } } as RosterPlayer
        mocks.focusData.data = rosterData([injured, extra, irOccupant])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })

        const row = screen.root.findAllByType('RosterPlayerItem' as React.ElementType)
            .find(node => node.props.item.id === 'injured')!
        await act(async () => row.props.onToggleIR(injured))
        expect(showAlert).toHaveBeenCalledWith('Active roster over limit', expect.stringContaining('Drop a player'))
        expect(screen.root.findByType('IRSwapModal' as React.ElementType).props.injuredPlayer).toBeNull()
    })

    it('keeps IR Full alert when irSlots is 0 or IR is over limit', async () => {
        mocks.eligible = true
        mocks.league.roster_size = 1
        mocks.league.ir_slots = 0
        const injured = { id: 'injured', is_on_ir: false, is_on_taxi: false,
            players: { id: 'injured-p', display_name: 'Jimmy Butler', eligible_positions: ['SF'], injury_status: 'Out' } } as RosterPlayer
        mocks.focusData.data = rosterData([injured])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        const row = screen.root.findAllByType('RosterPlayerItem' as React.ElementType)
            .find(node => node.props.item.id === 'injured')!
        await act(async () => row.props.onToggleIR(injured))
        expect(showAlert).toHaveBeenCalledWith('IR Full', expect.any(String))
        expect(screen.root.findByType('IRSwapModal' as React.ElementType).props.injuredPlayer).toBeNull()
    })

    it('aborts bench-to-IR swap when roster limits change before picking an IR player', async () => {
        mocks.eligible = true
        mocks.league.roster_size = 1
        mocks.league.ir_slots = 1
        const injured = { id: 'injured', is_on_ir: false, is_on_taxi: false,
            players: { id: 'injured-p', display_name: 'Jimmy Butler', eligible_positions: ['SF'], injury_status: 'Out' } } as RosterPlayer
        const irOccupant = { id: 'ir-1', is_on_ir: true, is_on_taxi: false,
            players: { id: 'ir-p', display_name: 'Alex Caruso', eligible_positions: ['PG'], injury_status: null } } as RosterPlayer
        mocks.focusData.data = rosterData([injured, irOccupant])
        await act(async () => { screen = create(React.createElement(RosterScreen)) })
        const row = screen.root.findAllByType('RosterPlayerItem' as React.ElementType)
            .find(node => node.props.item.id === 'injured')!
        await act(async () => row.props.onToggleIR(injured))
        await changeLimits(2)
        await act(async () => screen.root.findByType('IRSwapModal' as React.ElementType).props.onSwap('ir-1'))
        expect(showAlert).toHaveBeenCalledWith('Roster settings changed', expect.any(String))
        expect(confirmAction).not.toHaveBeenCalled()
        expect(activateRosterPlayerWithOverflow).not.toHaveBeenCalled()
        expect(screen.root.findByType('IRSwapModal' as React.ElementType).props.injuredPlayer).toBeNull()
    })

})
