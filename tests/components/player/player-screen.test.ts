// @vitest-environment happy-dom
import React from 'react'
import { act, fireEvent, isInaccessible, render, type RenderResult } from '@testing-library/react'
import { elements, findByText, testIdOf, labelOf, hintOf, findAllByTestId, findByTestId, findAllByLabel, findByLabel, textHosts, press, a11yState } from '@/tests/helpers/dom-tree'
import { findMock } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PlayerDetailScreen from '@/components/screens/player/[id]'
import { headerPlayer, memberTransactionState } from '@/tests/helpers/fixtures'
import { usePlayerScreenData } from '@/hooks/use-player-screen-data'
import { confirmAction, showAlert } from '@/lib/alert'
import { dropPlayer } from '@/lib/roster'
import { getPlayerTransactionHistory } from '@/lib/players'
import { notifyMemberClaimsChanged } from '@/lib/claim-updates'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/player/PlayerHeader', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/player/PlayerHeader')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, PlayerHeader: spyComponent('PlayerHeader', original.PlayerHeader) }
})
vi.mock('@/components/player/StatsOverview', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/player/StatsOverview')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, StatsOverview: spyComponent('StatsOverview', original.StatsOverview) }
})

const state = vi.hoisted(() => ({
    params: { id: 'player', playerHeader: undefined as string | undefined },
    data: {} as Record<string, unknown>, roster: vi.fn(), locks: [] as import('@/lib/locked-assets').AssetLock[], add: vi.fn(), push: vi.fn(), dismissTo: vi.fn(),
    refresh: undefined as (() => Promise<void>) | undefined,
    canRead: () => true, isCurrent: () => true,
}))
vi.mock('@/lib/navigation', () => ({ Stack: { Screen: () => null }, useLocalSearchParams: () => state.params, useRouter: () => ({ push: state.push, dismissTo: state.dismissTo }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league', scoring_settings: { points: 1 } }, membershipValidated: true }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' }, loading: false }) }))
vi.mock('@/hooks/use-player-screen-data', () => ({ usePlayerScreenData: vi.fn(() => state.data) }))
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => true }))
vi.mock('@/hooks/use-quick-add', () => ({ useQuickAdd: (options: { onChanged: () => Promise<void> }) => {
    state.refresh = options.onChanged
    return { isAdding: () => false, addBlockedReason: null, handleAdd: state.add, handleClaim: state.add, dropPickerPlayer: null, irModal: null, irMoveCandidates: [] }
} }))
vi.mock('@/lib/roster-add-flow', () => ({ loadPickupState: state.roster }))
vi.mock('@/lib/roster', () => ({ dropPlayer: vi.fn() }))
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn(), confirmAction: vi.fn() }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Page: mockHost('Page'), FilterSelect: mockHost('FilterSelect'), BackButton: mockHost('BackButton'), usePageMetrics: () => ({ padX: 16, usableWidth: 370, compact: true }) }) })
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })
vi.mock('@/components/IRResolutionModal', () => ({ IRResolutionModal: () => null }))
vi.mock('@/components/DropPlayerPickerModal', () => ({ DropPlayerPickerModal: () => null }))
vi.mock('@/components/ScreenErrorFallback', () => ({ ScreenErrorFallback: () => null }))
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/PosTag', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PosTag: mockHost('PosTag') }) })
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => null }))
vi.mock('@/lib/players', () => ({ getEligiblePositions: () => ['PG'], getPlayerTransactionHistory: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
let screen: RenderResult | undefined
const button = () => findByLabel(screen!.baseElement, 'Claim Player A')
beforeEach(() => {
    vi.clearAllMocks()
    state.locks = []
    state.params = { id: 'player', playerHeader: undefined }
    state.data = {
        opened: {}, toggleSection: vi.fn(), news: [],
        player: { ...headerPlayer(), id: 'player' }, loading: false, canRead: state.canRead,
        readEpoch: 'first', isCurrentRead: state.isCurrent, rosterRevision: 0,
        availableSeasons: [2026, 2025], selectedSeason: 2026, seasonAverages: null, seasonLoading: true,
        gameLog: [], fantasyPointsMap: new Map(), avgFantasyPoints: 0,
        nextProjection: null, projectionSettled: false, transactions: [], initialSettled: true,
    }
    state.roster.mockResolvedValue({ status: { status: 'free_agent' }, transactionState: memberTransactionState(), claimPending: false })
})
afterEach(async () => { await act(async () => { screen?.unmount() }); screen = undefined })

async function openDrop() {
    state.data.isCurrentRead = (epoch: string) => epoch === state.data.readEpoch
    state.roster.mockResolvedValue({ status: { status: 'mine', rosterPlayerId: 'roster-a' }, transactionState: memberTransactionState() })
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    await act(async () => press(findByLabel(screen!.baseElement, 'Drop Player A')))
    return vi.mocked(confirmAction).mock.calls[0][2]
}

async function hideAndReturn() {
    for (const readEpoch of ['background', 'visible']) {
        state.data = { ...state.data, readEpoch, canRead: () => readEpoch === 'visible' }
        await act(async () => screen!.rerender(React.createElement(PlayerDetailScreen)))
    }
}

it('honors a profile Drop confirmed after returning to the same player', async () => {
    const approve = await openDrop()
    await hideAndReturn()
    await act(async () => approve())
    expect(dropPlayer).toHaveBeenCalledExactlyOnceWith('roster-a')
    expect(state.dismissTo).toHaveBeenCalledExactlyOnceWith('/(tabs)/roster')
})

it('reports a failed Drop and restores the action after a return during the write', async () => {
    const approve = await openDrop()
    let reject!: (error: Error) => void
    vi.mocked(dropPlayer).mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
    await act(async () => { approve() })
    const button = () => findByLabel(screen!.baseElement, 'Drop Player A') as HTMLButtonElement
    expect(button().disabled).toBe(true)
    await hideAndReturn()
    await act(async () => reject(new Error('The game has started.')))
    expect(showAlert).toHaveBeenCalledWith('Error', 'The game has started.')
    expect(button().disabled).toBe(false)
    expect(state.dismissTo).not.toHaveBeenCalled()
})

it('still sends a Drop confirmed after leaving the profile', async () => {
    const approve = await openDrop()
    await act(async () => screen!.unmount())
    await act(async () => approve())
    expect(dropPlayer).toHaveBeenCalledExactlyOnceWith('roster-a')
})

it('keeps the persistent player owner stable after a new session for the same member', async () => {
    setSessionOwner('user')
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const firstOwner = vi.mocked(usePlayerScreenData).mock.calls.at(-1)![2]!.ownerKey
    setSessionOwner(null)
    setSessionOwner('user')
    await act(async () => screen!.rerender(React.createElement(PlayerDetailScreen)))
    expect(vi.mocked(usePlayerScreenData).mock.calls.at(-1)![2]!.ownerKey).toBe(firstOwner)
})

it('reveals the header and averages while other resources are still pending', async () => {
    state.data.initialSettled = false
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    expect(instancesOf('PlayerHeader')).toHaveLength(1)
    expect(instancesOf('StatsOverview')).toHaveLength(1)
    state.data = { ...state.data, initialSettled: true, seasonLoading: false, projectionSettled: true }
    await act(async () => { screen!.rerender(React.createElement(PlayerDetailScreen)) })
    const header = instanceOf('PlayerHeader')
    expect((button() as HTMLButtonElement).disabled).toBe(false)
    state.data = { ...state.data, initialSettled: false, seasonLoading: true }
    await act(async () => { screen!.rerender(React.createElement(PlayerDetailScreen)) })
    expect(instanceOf('PlayerHeader')).toBe(header)
    expect((button() as HTMLButtonElement).disabled).toBe(false)
})

it('never removes, relabels or disables Claim during status refresh, failure, or unrelated stats updates', async () => {
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    expect((button() as HTMLButtonElement).disabled).toBe(false)
    let reject!: (error: Error) => void
    state.roster.mockReturnValueOnce(new Promise((_, failure) => { reject = failure }))
    let refresh!: Promise<void>
    await act(async () => { refresh = state.refresh!() })
    expect((button() as HTMLButtonElement).disabled).toBe(false)
    expect(findByText(button(), 'Claim')).toBeDefined()
    state.data = { ...state.data, avgFantasyPoints: 45, projectionSettled: true }
    await act(async () => { screen!.rerender(React.createElement(PlayerDetailScreen)) })
    expect(state.roster).toHaveBeenCalledTimes(2)
    expect((button() as HTMLButtonElement).disabled).toBe(false)
    await act(async () => { reject(new Error('unavailable')); await refresh })
    expect((button() as HTMLButtonElement).disabled).toBe(false)
    await act(async () => press(button()))
    expect(state.add).toHaveBeenCalledWith(expect.objectContaining({ id: 'player', display_name: 'Player A', injury_status: null, years_exp: 2 }))
})

it('reads known roster status only for roster signals and exposes retry after a cold failure', async () => {
    state.roster.mockRejectedValueOnce(new Error('unavailable'))
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const retry = findByLabel(screen!.baseElement, 'Retry Player A')
    expect((retry as HTMLButtonElement).disabled).toBe(false)
    await act(async () => { await press(retry) })
    expect((button() as HTMLButtonElement).disabled).toBe(false)
    expect(state.roster).toHaveBeenCalledTimes(2)
    state.data = { ...state.data, readEpoch: 'resumed' }
    await act(async () => { screen!.rerender(React.createElement(PlayerDetailScreen)) })
    expect(state.roster).toHaveBeenCalledTimes(2)
    state.data = { ...state.data, rosterRevision: 1 }
    await act(async () => { screen!.rerender(React.createElement(PlayerDetailScreen)) })
    expect(state.roster).toHaveBeenCalledTimes(3)
})

it('uses the tapped identity when fresh player details are unavailable', async () => {
    state.params.playerHeader = JSON.stringify({ ...headerPlayer({ nba_team: 'BOS' }), id: 'player' })
    state.data.player = null
    state.data.loading = true
    state.data.initialSettled = false
    state.roster.mockReturnValue(new Promise(() => {}))
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const header = () => instanceOf('PlayerHeader').props.player
    expect(header().display_name).toBe('Player A')
    expect(header().nba_team).toBe('BOS')
    expect(header().eligible_positions).toEqual(['PG'])
    expect(instanceOf('StatsOverview').props.loading).toBe(true)
    state.data = { ...state.data, player: { ...headerPlayer({ display_name: 'Fresh name' }), id: 'player' }, loading: false }
    await act(async () => { screen!.rerender(React.createElement(PlayerDetailScreen)) })
    expect(header().display_name).toBe('Fresh name')
    expect(header().nba_team).toBe('LAL')
})

it.each([
    'invalid json',
    JSON.stringify({ id: 'another-player', display_name: 'Wrong player' }),
    JSON.stringify({ id: 'player', display_name: 'Partial player', eligible_positions: [42] }),
])('ignores invalid or mismatched navigation data: %s', async playerHeader => {
    state.params.playerHeader = playerHeader
    state.data.player = null
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    expect(instanceOf('PlayerHeader').props.player.display_name).toBe('Player')
})

it('keeps Claim visible for an injured player during roster refresh and passes the injury designation', async () => {
    state.data.player = { ...headerPlayer({ injury_status: 'Out' }), id: 'player' }
    state.roster.mockResolvedValue({ status: { status: 'free_agent' }, transactionState: memberTransactionState(), claimPending: false, roster: [] })
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const action = () => findByLabel(screen!.baseElement, 'Claim Player A')
    expect((action() as HTMLButtonElement).disabled).toBe(false)
    state.roster.mockReturnValueOnce(new Promise(() => {}))
    await act(async () => { void state.refresh!() })
    expect((action() as HTMLButtonElement).disabled).toBe(false)
    await act(async () => press(action()))
    expect(state.add).toHaveBeenCalledWith(expect.objectContaining({ id: 'player', display_name: 'Player A', injury_status: 'Out', years_exp: 2 }))
})

it('keeps the selected season focused without flashing a generic profile or showing the previous stats', async () => {
    state.data.handleSeasonSelect = (selectedSeason: number) => {
        state.data = { ...state.data, selectedSeason, availableSeasons: [2026], player: null, loading: true, gameLog: [] }
    }
    state.data.gameLog = [{ gameId: 'october', gameDate: '2025-10-22', opponent: 'vs BOS' }]
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const season = screen!.getByRole('combobox', { name: 'Season' }) as HTMLSelectElement
    season.focus()
    fireEvent.change(season, { target: { value: '2025' } })
    screen!.rerender(React.createElement(PlayerDetailScreen))
    expect(document.activeElement).toBe(season)
    expect(season.value).toBe('2025')
    expect(screen!.getByText('Player A')).toBeDefined()
    expect(screen!.queryByText('vs BOS')).toBeNull()
    const retrySeason = vi.fn()
    state.data = { ...state.data, loading: false, seasonLoading: false, playerError: 'Unavailable', seasonError: 'Unavailable', retrySeason }
    screen!.rerender(React.createElement(PlayerDetailScreen))
    expect(screen!.queryByText('No games yet')).toBeNull()
    expect(document.activeElement).toBe(season)
    fireEvent.click(screen!.getByRole('button', { name: 'Retry season' }))
    expect(retrySeason).toHaveBeenCalledOnce()
    state.params.id = 'second-player'
    screen!.rerender(React.createElement(PlayerDetailScreen))
    expect(screen!.queryByText('Player A')).toBeNull()
    expect(screen!.queryByRole('combobox')).toBeNull()
})

it('keeps the action above the scroll and previews the ten newest games in the phone Full grid', async () => {
    const games = Array.from({ length: 15 }, (_, index) => ({
        gameId: `game-${index}`, gameDate: `2026-10-${10 + index}`, opponent: 'vs BOS', isHome: true, didNotPlay: false,
        minutes: 30, points: 20, rebounds: 5, assists: 4, steals: 1, blocks: 1, turnovers: 2,
        personalFouls: 2, fgMade: 7, fgAttempted: 15, threeMade: 3, threeAttempted: 7,
        ftMade: 3, ftAttempted: 4, plusMinus: 4, doubleDouble: false, tripleDouble: false,
    }))
    state.data = { ...state.data, gameLog: games }
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const scroll = findByTestId(screen!.baseElement, 'player-detail-scroll')
    expect(findAllByLabel(scroll, 'Claim Player A')).toHaveLength(0)
    expect(instancesOf('PlayerHeader')).toHaveLength(1)
    const rows = elements(scroll).filter(node => String(testIdOf(node) ?? '').startsWith('game-log-row-'))
    expect(rows).toHaveLength(10)
    expect(rows[0].textContent).toContain('Oct 24')
    expect(a11yState(findByLabel(screen!.baseElement, 'Game log'))).toEqual({ expanded: false })
    await act(async () => press(findByLabel(screen!.baseElement, 'Show all games')))
    expect(state.data.toggleSection).toHaveBeenCalledWith('games')
})

it('exposes each player section button by name and expanded state without repeating the label', async () => {
    state.data.gameLog = Array.from({ length: 11 }, (_, i) => ({ gameId: `game-${i}`, gameDate: `2026-10-${10 + i}`, opponent: 'vs BOS' }))
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    for (const [name, section] of [['Game log', 'games'], ['News', 'news'], ['League history', 'history']]) {
        const toggle = screen!.getByRole('button', { name, expanded: false })
        expect(isInaccessible(screen!.getByText(name))).toBe(true)
        await act(async () => press(toggle))
        expect(state.data.toggleSection).toHaveBeenLastCalledWith(section)
        state.data.opened = { [section]: true }
        await act(async () => screen!.rerender(React.createElement(PlayerDetailScreen)))
        expect(screen!.getByRole('button', { name, expanded: true })).toBe(toggle)
    }
})

it("opens a trade for another team's player from the main action", async () => {
    state.roster.mockResolvedValue({ status: { status: 'taken', ownerTeamName: 'Other team' }, transactionState: null, claimPending: false })
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const trade = findByLabel(screen!.baseElement, 'Trade Player A')
    expect((trade as HTMLButtonElement).disabled).toBe(false)
    await act(async () => press(trade))
    expect(state.push).toHaveBeenCalledWith('/(modals)/propose-trade?requestPlayerId=player')
    expect(state.add).not.toHaveBeenCalled()
})

it('dismisses the player page when viewing an existing claim', async () => {
    state.roster.mockResolvedValue({ status: { status: 'on_waivers', logId: 'waiver', clearsAt: '2099-01-01' }, transactionState: null, claimPending: true })
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const action = instanceOf('PlayerHeader').props.action
    expect(action.label).toBe('View claim')
    await act(async () => action.onClick())
    expect(state.dismissTo).toHaveBeenCalledExactlyOnceWith('/players?section=waivers')
    expect(state.push).not.toHaveBeenCalled()
})

it('updates Claim on an ownership change even when the season refresh is already queued', async () => {
    const pickup = { status: { status: 'free_agent' }, claimPending: false, transactionState: null, roster: [] }
    state.data.view = { pickup }
    state.roster.mockResolvedValue(pickup)
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    expect(button()).toBeDefined()
    const taken = { ...pickup, status: { status: 'taken', ownerTeamName: 'North Stars', isOnTaxi: false } }
    state.roster.mockResolvedValue(taken)
    state.data.view = { pickup: taken }
    await act(async () => screen!.rerender(React.createElement(PlayerDetailScreen)))
    expect(screen!.getByRole('button', { name: 'Trade Player A' })).toBeDefined()
    expect(screen!.baseElement.textContent).toContain('North Stars')
})

it('changes Claim to View claim after this member submits a claim and ignores other members', async () => {
    state.roster.mockResolvedValue({ status: { status: 'on_waivers' }, transactionState: null, claimPending: false })
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    expect(instanceOf('PlayerHeader').props.action.label).toBe('Claim')
    await act(async () => notifyMemberClaimsChanged('other'))
    expect(state.roster).toHaveBeenCalledTimes(1)
    state.roster.mockResolvedValue({ status: { status: 'on_waivers' }, transactionState: null, claimPending: true })
    await act(async () => notifyMemberClaimsChanged('member'))
    expect(state.roster).toHaveBeenCalledTimes(2)
    expect(instanceOf('PlayerHeader').props.action.label).toBe('View claim')
})

it('reloads the claim after returning from the claim sheet while background reads stay paused', async () => {
    let readable = true
    state.data.canRead = () => readable
    state.data.isCurrentRead = () => readable
    state.roster.mockResolvedValue({ status: { status: 'on_waivers' }, transactionState: null, claimPending: false })
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    readable = false
    state.data = { ...state.data, readEpoch: 'claim-sheet' }
    await act(async () => screen!.rerender(React.createElement(PlayerDetailScreen)))
    state.roster.mockResolvedValue({ status: { status: 'on_waivers' }, transactionState: null, claimPending: true })
    await act(async () => notifyMemberClaimsChanged('member'))
    expect(state.roster).toHaveBeenCalledTimes(1)
    readable = true
    state.data = { ...state.data, readEpoch: 'returned' }
    await act(async () => screen!.rerender(React.createElement(PlayerDetailScreen)))
    expect(state.roster).toHaveBeenCalledTimes(2)
    expect(instanceOf('PlayerHeader').props.action.label).toBe('View claim')
})

it('omits player watch controls from the player page', async () => {
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    expect(findAllByLabel(screen!.baseElement, 'Watch player for drops')).toHaveLength(0)
})

it('paints completed averages without waiting for history, projection, or pickup state', async () => {
    state.roster.mockReturnValue(new Promise(() => {}))
    state.data = { ...state.data, initialSettled: false, seasonLoading: false, seasonAverages: { gamesPlayed: 30, avgPoints: 24, avgRebounds: 5, avgAssists: 8, avgSteals: 1, avgBlocks: 1, avgTurnovers: 2, avgThreePointersMade: 3, avgMinutesPlayed: 30 }, projectionSettled: false }
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    expect(instanceOf('PlayerHeader').props.player.display_name).toBe('Player A')
    expect(instanceOf('StatsOverview').props.averages.avgPoints).toBe(24)
    expect(instanceOf('StatsOverview').props.loading).toBe(false)
})

it('shows the injury detail beside the initial profile and keeps sections closed', async () => {
    state.data.player = { ...headerPlayer(), id: 'player', injury_status: 'Out', injury_reason: 'Ankle', injury_expected_return: 'Day to day' }
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    expect(findByText(screen!.baseElement, 'Out · Ankle · Day to day')).toBeDefined()
    for (const label of ['News', 'League history']) {
        const toggle = findByLabel(screen!.baseElement, label)
        expect(a11yState(toggle)).toEqual({ expanded: false })
    }
    expect(findAllByLabel(screen!.baseElement, 'Game log')).toHaveLength(0)
    expect(findByText(screen!.baseElement, 'No games yet')).toBeDefined()
    await act(async () => press(findByLabel(screen!.baseElement, 'News')))
    expect(state.data.toggleSection).toHaveBeenCalledExactlyOnceWith('news')
})

vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: { roster: [{ players: { id: state.params.id }, assetLocks: state.locks }] } }) }))

it('passes the current player reservation into the header without source text', async () => {
    state.locks = [{ assetKind: 'player', assetId: state.params.id, sourceKind: 'trade', sourceId: 'hidden-id', reason: 'Locked by trade hidden-id.' }]
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    expect(findAllByLabel(screen!.baseElement, 'Locked by a pending trade')).toHaveLength(1)
    expect(screen!.baseElement.textContent).not.toContain('hidden-id')
})

it('keeps loaded League history through a profile refresh without hiding updated team names', async () => {
    const transactions = Array.from({ length: 22 }, (_, index) => ({
        id: `event-${index}`, label: index % 2 ? 'Added' : 'Dropped', transactionType: index % 2 ? 'fa_add' : 'fa_drop',
        teamName: 'Harbor', occurredAt: new Date(Date.UTC(2026, 11, 30 - index * 2)).toISOString(),
    }))
    const first = transactions.slice(0, 20)
    state.data = { ...state.data, opened: { history: true }, transactions: first }
    vi.mocked(getPlayerTransactionHistory).mockResolvedValueOnce(transactions.slice(20))
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    await act(async () => press(screen!.getByRole('button', { name: 'Load More' })))
    expect(screen!.getAllByText('Harbor')).toHaveLength(22)
    state.data.transactions = first.map((entry, index) => index === 0 ? { ...entry, teamName: 'North Pier' } : { ...entry })
    screen!.rerender(React.createElement(PlayerDetailScreen))
    expect(screen!.getByText('North Pier')).toBeDefined()
    expect(screen!.getAllByText('Harbor')).toHaveLength(21)
    expect(screen!.queryByRole('button', { name: 'Load More' })).toBeNull()
})

it('shows the publish date beside each player news item', async () => {
    state.data = { ...state.data, opened: { news: true }, news: [
        { id: 'news-1', title: 'First story', summary: 'First', source: 'Wire', url: null, published_at: '2026-12-06T20:00:00Z' },
        { id: 'news-2', title: 'Second story', summary: 'Second', source: 'Blog', url: null, published_at: '2026-12-04T20:00:00Z' },
    ] }
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const text = textHosts(screen!.baseElement).map(node => React.Children.toArray(node.textContent).join(''))
    expect(text).toContain('Wire · Dec 6, 2026')
    expect(text).toContain('Blog · Dec 4, 2026')
    expect(text.indexOf('Wire · Dec 6, 2026')).toBeLessThan(text.indexOf('Blog · Dec 4, 2026'))
})

it('shows age, experience, and rank as one row inside Player info and absent from the header', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-07T18:00:00Z'))
    state.data.player = { ...headerPlayer({ dynasty_rank: 12, dynasty_rank_source: 'hashtagbasketball.com', dynasty_rank_fetched_at: '2026-11-28T20:00:00Z', birthdate: '1999-12-07', years_exp: 3, height_inches: 80, weight_lb: 222, draft_status: 'drafted', draft_year: 2026, draft_round: 1, draft_overall_pick: 21 }), id: 'player' }
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const row = findByTestId(screen!.baseElement, 'player-summary-row')
    expect(row.className).toContain('summaryRow')
    expect(textHosts(row).slice(0, 3).map(node => node.textContent)).toEqual([
        'Turns 27 today · Yr 4', ' · ', 'Dynasty rank #12',
    ])
    const summary = findByTestId(row, 'player-summary-line')
    expect(summary.className).toContain('summaryText')
    const rankControl = findByTestId(row, 'player-rank-control')
    expect(rankControl.tagName).toBe('BUTTON')
    expect(findByText(rankControl, 'Dynasty rank #12').className).toContain('summaryText')
    expect(rankControl.className).toContain('rankControl')
    expect(labelOf(rankControl)).toBe('Dynasty rank #12')
    expect(hintOf(rankControl)).toContain('Pancake does not compute it.')
    const rankSheet = findMock(screen!.baseElement, 'Sheet')
    expect(rankSheet.props.title).toBe('Dynasty rank #12')
    await act(async () => press(rankControl))
    expect(findMock(screen!.baseElement, 'Sheet').props.visible).toBe(true)
    // PlayerHeader shows no summary line; the summary sits below it in the scroller.
    const header = screen!.baseElement.querySelector<HTMLElement>('.avatarWrap')!.closest<HTMLElement>('.header')!
    expect(findAllByTestId(header, 'player-summary-line')).toHaveLength(0)
    expect(findByTestId(screen!.baseElement, 'player-availability')).toBeDefined()
    expect(findByTestId(screen!.baseElement, 'player-bio-line').textContent).toBe('6′8″, 222 lb · 2026 draft DET RD 1 #21')
    vi.useRealTimers()
})

it('shows only the latest measured draft combine wingspan in Player info', async () => {
    // NBA.com measured Trey Alexander at 82 inches, then 82.5 at his next combine.
    state.data.player = { ...headerPlayer({ display_name: 'Trey Alexander', nba_id: '1641725' }), id: 'player' }
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const info = findByTestId(screen!.baseElement, 'player-availability').parentElement
    expect(info?.textContent).toContain('Wingspan 6′10.5″')

    state.data.player = { ...headerPlayer({ display_name: 'Nikola Jokić', nba_id: '203999', height_inches: 83 }), id: 'player' }
    await act(async () => screen!.rerender(React.createElement(PlayerDetailScreen)))
    expect(screen!.baseElement.textContent).not.toContain('Wingspan')
})

it('leaves no trailing separator when the player has no dynasty rank', async () => {
    state.data.player = { ...headerPlayer({ dynasty_rank: null, years_exp: 2 }), id: 'player' }
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const row = findByTestId(screen!.baseElement, 'player-summary-row')
    expect(findByTestId(row, 'player-summary-line').textContent).toBe('Yr 3')
    expect(findAllByTestId(row, 'player-summary-separator')).toHaveLength(0)
    expect(findAllByTestId(row, 'player-rank-control')).toHaveLength(0)
})

it('shows a lone dynasty rank without a leading separator when age and experience are unknown', async () => {
    state.data.player = { ...headerPlayer({ dynasty_rank: 12, birthdate: null, years_exp: null }), id: 'player' }
    await act(async () => { screen = render(React.createElement(PlayerDetailScreen)) })
    const row = findByTestId(screen!.baseElement, 'player-summary-row')
    expect(findAllByTestId(row, 'player-summary-line')).toHaveLength(0)
    expect(findAllByTestId(row, 'player-summary-separator')).toHaveLength(0)
    expect(findByText(findByTestId(row, 'player-rank-control'), 'Dynasty rank #12')).toBeDefined()
})
