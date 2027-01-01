// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PlayerDetailScreen from '@/components/screens/player/[id]'
import { writeSavedPlayersCache } from '@/lib/saved-players'
import { headerPlayer, memberTransactionState } from '../../helpers/fixtures'
import { a11yState, findByLabel, press } from '../../helpers/dom-tree'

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


let screen: RenderResult | undefined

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
    savedApi.fetchSavedPlayerIds.mockReset().mockResolvedValue([])
    savedApi.setPlayerSaved.mockImplementation(async (_leagueId, _playerId, saved) => saved)
})

afterEach(async () => {
    await act(async () => { screen?.unmount() })
    screen = undefined
})

it('saves and unsaves the player from the profile header', async () => {
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })

    const save = () => findByLabel(screen!.baseElement, 'Save Player A to saved list')
    expect(a11yState(save())).toEqual({ selected: false }); expect((save() as HTMLButtonElement).disabled).toBe(false)

    await act(async () => { await press(save()) })
    expect(savedApi.setPlayerSaved).toHaveBeenCalledExactlyOnceWith('league', 'player', true)
    const remove = findByLabel(screen!.baseElement, 'Remove Player A from saved list')
    expect(a11yState(remove)).toEqual({ selected: true })
    expect((remove as HTMLButtonElement).disabled).toBe(false)

    const unsave = () => findByLabel(screen!.baseElement, 'Remove Player A from saved list')
    await act(async () => { await press(unsave()) })
    expect(savedApi.setPlayerSaved).toHaveBeenLastCalledWith('league', 'player', false)
    expect(a11yState(save())).toEqual({ selected: false }); expect((save() as HTMLButtonElement).disabled).toBe(false)
})

it('disables the profile save control while offline', async () => {
    state.online = false
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })

    expect(a11yState(findByLabel(screen!.baseElement, 'Save Player A to saved list'))).toEqual({ selected: false, disabled: true })
    expect(savedApi.fetchSavedPlayerIds).not.toHaveBeenCalled()
})

it('keeps the player unsaved and shows the error when saving fails', async () => {
    savedApi.setPlayerSaved.mockRejectedValueOnce(new Error('Network failed'))
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })

    await act(async () => { await press(findByLabel(screen!.baseElement, 'Save Player A to saved list')) })
    const save = findByLabel(screen!.baseElement, 'Save Player A to saved list')
    expect(a11yState(save)).toEqual({ selected: false })
    expect((save as HTMLButtonElement).disabled).toBe(false)
    expect(screen!.baseElement.querySelector('[role="alert"]')!.textContent).toBe('Network failed')
})

it('waits for a verified bookmark and offers a retry after a cold membership error', async () => {
    const read = Promise.withResolvers<string[]>()
    savedApi.fetchSavedPlayerIds.mockReturnValueOnce(read.promise).mockResolvedValueOnce(['player'])
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    expect(screen!.queryByLabelText('Save Player A to saved list')).toBeNull()
    // PANC-631: the place is held before the bookmark is ready, so the row's actions do not move under a press.
    expect(screen!.queryByTestId('player-bookmark-space')).not.toBeNull()
    await act(async () => read.reject(new Error('Membership unavailable')))
    const save = findByLabel(screen!.baseElement, 'Save Player A to saved list') as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect(screen!.queryByTestId('player-bookmark-space')).toBeNull()
    await act(async () => { await press(findByLabel(screen!.baseElement, 'Retry saved players')) })
    expect(findByLabel(screen!.baseElement, 'Remove Player A from saved list')).toBe(save)
    expect(save.disabled).toBe(false)
    expect(savedApi.setPlayerSaved).not.toHaveBeenCalled()
})

it('never enables bookmarking a player from an unverified profile placeholder', async () => {
    const profile = state.data
    state.data = { ...profile, loading: true, player: null }
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    expect(screen!.baseElement.querySelector('[aria-label$="saved list"]')).toBeNull()
    expect(savedApi.setPlayerSaved).not.toHaveBeenCalled()

    const write = Promise.withResolvers<boolean>()
    savedApi.setPlayerSaved.mockReturnValueOnce(write.promise)
    state.data = profile
    await act(async () => screen!.rerender(React.createElement(PlayerDetailScreen)))
    const save = findByLabel(screen!.baseElement, 'Save Player A to saved list') as HTMLButtonElement
    expect(save.disabled).toBe(false)
    await act(async () => { save.click(); save.click() })
    expect(savedApi.setPlayerSaved).toHaveBeenCalledExactlyOnceWith('league', 'player', true)
    expect(a11yState(save)).toEqual({ selected: false, disabled: true })
    await act(async () => write.resolve(true))
    expect(findByLabel(screen!.baseElement, 'Remove Player A from saved list')).toBe(save)
    expect(a11yState(save)).toEqual({ selected: true })
})
