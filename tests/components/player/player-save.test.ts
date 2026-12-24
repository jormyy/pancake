import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PlayerDetailScreen from '@/components/screens/player/[id]'
import { writeSavedPlayersCache } from '@/lib/saved-players'
import { headerPlayer, memberTransactionState } from '../../helpers/fixtures'

const state = vi.hoisted(() => ({
    params: { id: 'player' },
    data: {} as Record<string, unknown>,
    roster: vi.fn(),
    online: true,
}))
const savedApi = vi.hoisted(() => ({
    fetchSavedPlayerIds: vi.fn<() => Promise<string[]>>(),
    setPlayerSaved: vi.fn<(leagueId: string, playerId: string, saved: boolean) => Promise<boolean>>(),
}))

vi.mock('react-native', () => ({
    View: 'View', Text: 'Text', Image: 'Image', Pressable: 'Pressable', ScrollView: 'ScrollView',
    Platform: { OS: 'web' }, StyleSheet: { create: (styles: unknown) => styles },
}))
vi.mock('@/lib/navigation', () => ({ Stack: { Screen: () => null }, useLocalSearchParams: () => state.params, useRouter: () => ({ push: vi.fn(), dismissTo: vi.fn() }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league', scoring_settings: { points: 1 } }, membershipValidated: true }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' }, loading: false }) }))
vi.mock('@/hooks/use-player-screen-data', () => ({ usePlayerScreenData: () => state.data }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => state.online }))
vi.mock('@/hooks/use-quick-add', () => ({ useQuickAdd: () => ({ adding: null, addBlockedReason: null, handleAdd: vi.fn(), handleClaim: vi.fn(), dropPickerPlayer: null, irModal: null, irMoveCandidates: [] }) }))
vi.mock('@/lib/roster-add-flow', () => ({ loadPickupState: state.roster }))
vi.mock('@/lib/roster', () => ({ dropPlayer: vi.fn() }))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn(), confirmAction: vi.fn() }))
vi.mock('@/components/ui', () => ({ Page: 'Page', FilterSelect: 'FilterSelect', BackButton: 'BackButton', usePageMetrics: () => ({ padX: 16, usableWidth: 370 }) }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ui/useEdgeFade', () => ({ useEdgeFade: () => ({}) }))
vi.mock('@/components/ui/Sheet', () => ({ Sheet: 'Sheet' }))
vi.mock('@/components/IRResolutionModal', () => ({ IRResolutionModal: () => null }))
vi.mock('@/components/DropPlayerPickerModal', () => ({ DropPlayerPickerModal: () => null }))
vi.mock('@/components/ScreenErrorFallback', () => ({ ScreenErrorFallback: () => null }))
vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))
vi.mock('@/components/PosTag', () => ({ PosTag: 'PosTag' }))
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => null }))
vi.mock('@/lib/players', () => ({ getEligiblePositions: () => ['PG'] }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/saved-players', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/saved-players')>()
    return { ...actual, fetchSavedPlayerIds: savedApi.fetchSavedPlayerIds, setPlayerSaved: savedApi.setPlayerSaved }
})
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: { roster: [] } }) }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let screen: ReactTestRenderer | undefined

beforeEach(() => {
    vi.clearAllMocks()
    state.online = true
    state.params = { id: 'player' }
    state.data = {
        opened: {}, toggleSection: vi.fn(), news: [],
        player: { ...headerPlayer(), id: 'player' }, loading: false, canRead: () => true,
        readEpoch: 'first', isCurrentRead: () => true, rosterRevision: 0,
        availableSeasons: [2026], selectedSeason: 2026, seasonAverages: null, seasonLoading: false,
        gameLog: [], fantasyPointsMap: new Map(), avgFantasyPoints: 0,
        nextProjection: null, projectionSettled: true, transactions: [], initialSettled: true,
    }
    state.roster.mockResolvedValue({ status: { status: 'free_agent' }, transactionState: memberTransactionState(), claimPending: false })
    writeSavedPlayersCache('user', 'league', 'member', [])
    savedApi.fetchSavedPlayerIds.mockResolvedValue([])
    savedApi.setPlayerSaved.mockImplementation(async (_leagueId, _playerId, saved) => saved)
})

afterEach(async () => {
    await act(async () => { screen?.unmount() })
    screen = undefined
})

it('saves and unsaves the player from the profile header', async () => {
    await act(async () => { screen = create(React.createElement(PlayerDetailScreen)) })

    const save = () => screen!.root.findByProps({ accessibilityLabel: 'Save Player A to saved list' })
    expect(save().props.accessibilityState).toEqual({ selected: false, disabled: false })

    await act(async () => { save().props.onPress() })
    expect(savedApi.setPlayerSaved).toHaveBeenCalledExactlyOnceWith('league', 'player', true)
    expect(screen!.root.findByProps({ accessibilityLabel: 'Remove Player A from saved list' }).props.accessibilityState).toEqual({ selected: true, disabled: false })

    const unsave = () => screen!.root.findByProps({ accessibilityLabel: 'Remove Player A from saved list' })
    await act(async () => { unsave().props.onPress() })
    expect(savedApi.setPlayerSaved).toHaveBeenLastCalledWith('league', 'player', false)
    expect(save().props.accessibilityState).toEqual({ selected: false, disabled: false })
})

it('disables the profile save control while offline', async () => {
    state.online = false
    await act(async () => { screen = create(React.createElement(PlayerDetailScreen)) })

    expect(screen!.root.findByProps({ accessibilityLabel: 'Save Player A to saved list' }).props.accessibilityState).toEqual({ selected: false, disabled: true })
    expect(savedApi.fetchSavedPlayerIds).not.toHaveBeenCalled()
})

it('keeps the player unsaved and shows the error when saving fails', async () => {
    savedApi.setPlayerSaved.mockRejectedValueOnce(new Error('Network failed'))
    await act(async () => { screen = create(React.createElement(PlayerDetailScreen)) })

    await act(async () => { screen!.root.findByProps({ accessibilityLabel: 'Save Player A to saved list' }).props.onPress() })
    expect(screen!.root.findByProps({ accessibilityLabel: 'Save Player A to saved list' }).props.accessibilityState).toEqual({ selected: false, disabled: false })
    expect(screen!.root.findByProps({ accessibilityRole: 'alert' }).props.children).toBe('Network failed')
})
