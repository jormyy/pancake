// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { elements, labelOf, textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RookieDraftRoomScreen from '@/components/screens/modals/rookie-draft-room'
import DraftRoomScreen from '@/components/screens/modals/draft-room'
import { confirmAction } from '@/lib/alert'
import { RookiePickRow } from '@/components/league/draft-room/RookiePickRow'

const mocks = vi.hoisted(() => ({
    replace: vi.fn(), dismissTo: vi.fn(), drop: vi.fn(), trim: vi.fn(),
    refresh: vi.fn(), hasState: true, loading: false, loadError: null as string | null,
    prospectsLoadError: null as string | null,
    nextMember: null as string | null,
    overflow: null as { newPlayerName: string } | null,
    trimOverflow: null as { excess: number; dropList: never[] } | null,
    trimAwaitingLimits: false,
    isCommissioner: false, seasonYear: undefined as number | undefined, isMock: false,
    selection: null as unknown, selectionOutcome: null as unknown,
    beginSelection: vi.fn(), chooseDestination: vi.fn(), toggleDrop: vi.fn(), cancelSelection: vi.fn(), confirmSelection: vi.fn(),
    picks: [] as unknown[], status: null as string | null, activeTab: 'prospects',
}))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 393, height: 852 }) }))
vi.mock('@/components/ui/VirtualList', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ VirtualList: mockHost('VirtualList') }) })
vi.mock('@/lib/navigation', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Redirect: mockHost('Redirect'), useLocalSearchParams: () => ({ draftId: 'draft' }), useRouter: () => ({ replace: mocks.replace, dismissTo: mocks.dismissTo }) }) })
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: { id: 'member' }, currentLeague: { id: 'league', roster_size: 1, ir_slots: 1, taxi_slots: 1 }, isCommissioner: mocks.isCommissioner,
}) }))
vi.mock('@/hooks/useRookieDraftRoomController', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ useRookieDraftRoomController: () => ({
    state: mocks.hasState ? { draft: { id: 'draft', leagueId: 'league', status: mocks.status ?? (mocks.overflow || mocks.nextMember ? 'in_progress' : 'completed'), isMock: mocks.isMock, seasonYear: mocks.seasonYear }, picks: mocks.picks, orders: [],
        nextPick: mocks.nextMember ? { memberId: mocks.nextMember, teamName: mockHost('Team on the clock'), round: 1, overallPick: 1 } : null } : null,
    actionsReady: true,
    loading: mocks.loading, loadError: mocks.loadError, prospectsLoadError: mocks.prospectsLoadError,
    query: '', setQuery: vi.fn(), prospects: [], prospectsLoading: false, picking: false,
    draftToTaxi: false, setDraftToTaxi: vi.fn(), activeTab: mocks.activeTab, setActiveTab: vi.fn(), secondsLeft: 0,
    pickError: null, completionError: null, rosterOverflow: mocks.overflow, rosterForDrop: [],
    resolvingOverflow: false, trimOverflow: mocks.trimOverflow, trimAwaitingLimits: mocks.trimAwaitingLimits, trimmingId: null, memberId: 'member',
    refresh: mocks.refresh, handleTrimDrop: mocks.trim, resolveByDrop: mocks.drop, handlePick: vi.fn(), handleCommissionerPick: vi.fn(),
    selection: mocks.selection, selectionOutcome: mocks.selectionOutcome, beginSelection: mocks.beginSelection,
    chooseSelectionDestination: mocks.chooseDestination, toggleSelectionDrop: mocks.toggleDrop,
    cancelSelection: mocks.cancelSelection, confirmSelection: mocks.confirmSelection,
}) }) })
vi.mock('@/components/ui/SegmentedControl', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ SegmentedControl: mockHost('SegmentedControl') }) })
vi.mock('@/lib/draft', () => ({ pauseDraft: vi.fn(), resetDraft: vi.fn(), resumeDraft: vi.fn(), stopDraft: vi.fn() }))
vi.mock('@/components/league/draft-room/DraftAdminBar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ DraftAdminBar: mockHost('DraftAdminBar') }) })
vi.mock('@/components/league/draft-room/DraftScreenHeader', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ DraftScreenHeader: mockHost('DraftScreenHeader') }) })
vi.mock('@/components/Motion', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PressButton: mockHost('PressButton') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/settings/SettingsGroup', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ SettingsRow: mockHost('SettingsRow'), SettingsToggle: mockHost('SettingsToggle') }) })
vi.mock('@/components/PosTag', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PosTag: mockHost('PosTag') }) })
vi.mock('@/components/ui/ErrorBanner', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ErrorBanner: mockHost('ErrorBanner') }) })
vi.mock('@/components/ui/LoadingState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LoadingState: mockHost('LoadingState') }) })
vi.mock('@/components/ui/Button', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ LoadingState: mockHost('LoadingState'), usePageMetrics: () => ({ padX: 16 }) }) })
vi.mock('@/components/league/draft-room/AuctionDraftSidePanel', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ AuctionDraftSidePanel: mockHost('AuctionDraftSidePanel') }) })
vi.mock('@/components/league/draft-room/AuctionIdlePanel', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ AuctionIdlePanel: mockHost('AuctionIdlePanel') }) })
vi.mock('@/components/league/draft-room/AuctionLivePanel', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ AuctionLivePanel: mockHost('AuctionLivePanel') }) })
vi.mock('@/hooks/useAuctionDraftRoomController', () => ({ useAuctionDraftRoomController: () => ({
    state: null, loading: mocks.loading, loadError: mocks.loadError, refresh: mocks.refresh,
}) }))
vi.mock('@/lib/alert', () => ({ showSuccess: vi.fn(), showAlert: vi.fn(), confirmAction: vi.fn() }))
vi.mock('@/lib/format', () => ({ countLabel: (count: number, word: string) => `${count} ${word}`, formatCountdown: (seconds: number) => `${seconds}s`, playerHeadshotUrl: () => '' }))

let screen: RenderResult
beforeEach(() => {
    vi.clearAllMocks(); mocks.overflow = null; mocks.trimOverflow = null; mocks.trimAwaitingLimits = false; mocks.nextMember = null
    mocks.hasState = true; mocks.loading = false; mocks.loadError = null; mocks.prospectsLoadError = null
    mocks.isCommissioner = false; mocks.seasonYear = undefined; mocks.isMock = false
    mocks.selection = null; mocks.selectionOutcome = null; mocks.picks = []; mocks.status = null; mocks.activeTab = 'prospects'
})
afterEach(async () => { await act(async () => screen?.unmount()) })

it('explains the roster and deadline requirements before stopping a rookie draft', async () => {
    mocks.isCommissioner = true
    mocks.nextMember = 'member'
    await act(async () => { screen = render(React.createElement(RookieDraftRoomScreen)) })
    await act(async () => findMock(screen.baseElement, 'DraftAdminBar').props.onStop())
    expect(confirmAction).toHaveBeenCalledWith('Stop draft?',
        'This ends the rookie draft now. Players already drafted stay on their rosters, and picks not yet made are used up. The season starts after every roster fits or at the opening-night deadline. This cannot be undone.',
        expect.any(Function), 'Stop Draft')
})

it.each(['member', 'other'])('only offers a pick when the manager owns the turn: %s', async (nextMember) => {
    mocks.nextMember = nextMember
    await act(async () => { screen = render(React.createElement(RookieDraftRoomScreen)) })
    const prospect = findMock(screen.baseElement, 'VirtualList').props.renderItem({
        item: { id: 'prospect', display_name: 'A rookie', nba_team: 'LAL', position: 'SG', nba_draft_number: 1 },
    })
    let row!: RenderResult
    await act(async () => { row = render(prospect) })
    try {
        const action = findMock(row.baseElement, 'PressButton')
        expect(action.props.disabled).toBe(nextMember !== 'member')
        expect(action.props.role).toBe(nextMember === 'member' ? 'button' : 'text')
        expect(action.props['aria-label']).toBe(nextMember === 'member' ? 'Select A rookie' : 'A rookie')
        expect(elements(row.baseElement).filter((node) => node.textContent === 'Select')).toHaveLength(nextMember === 'member' ? 1 : 0)
        if (nextMember === 'member') {
            await act(async () => action.props.onClick())
            expect(mocks.beginSelection).toHaveBeenCalledWith(expect.objectContaining({ id: 'prospect' }))
        }
    } finally { await act(async () => row.unmount()) }
})

const rosterRow = (id: string, location: 'active' | 'taxi') => ({
    id, is_on_ir: false, is_on_taxi: location === 'taxi', acquired_via: 'draft',
    players: { id: `player-${id}`, display_name: `Player ${id}`, nba_team: 'BOS', position: 'PG', eligible_positions: ['PG'], injury_status: null, nba_id: null, nba_draft_number: null, years_exp: 3 },
})
const selection = (overrides: Record<string, unknown> = {}) => ({
    player: { id: 'prospect', display_name: 'A rookie', nba_team: 'LAL', position: 'SG', nba_id: null, draft_overall_pick: 4, draft_round: 1, taxi_eligible: true },
    expectedOverallPick: 1, destination: 'active', dropIds: [], roster: [rosterRow('a1', 'active'), rosterRow('t1', 'taxi')],
    rosterError: null, error: null, requestId: 'request', ...overrides,
})
const sheetText = (sheet: ReturnType<RenderResult['root']['findByType']>) => textHosts(sheet)
    .map((node) => [node.textContent].flat(3).join('')).join(' | ')
const selectionSheet = () => findAllMocks(screen.baseElement, 'Sheet').find((node) => node.props.title === 'Draft A rookie')!

it('previews a full roster, requires a drop, and confirms only a legal final roster', async () => {
    mocks.nextMember = 'member'
    mocks.selection = selection()
    await act(async () => { screen = render(React.createElement(RookieDraftRoomScreen)) })
    let sheet = selectionSheet()
    expect(sheet.props.visible).toBe(true)
    expect(sheetText(sheet)).toContain('Active roster 2 of 1 · 1 over')
    expect(sheetText(sheet)).toContain('Your active roster is full. Choose who to drop:')
    const confirm = () => findAllMocks(sheet, 'Button').find((node) => node.props.title === 'Confirm pick')!
    expect(confirm().props.disabled).toBe(true)
    const drop = findAllMocks(sheet, 'PressButton').find((node) => node.props['aria-label'] === 'Drop Player a1')!
    await act(async () => drop.props.onClick())
    expect(mocks.toggleDrop).toHaveBeenCalledWith('a1')
    expect(findMock(sheet, 'SegmentedControl').props.options.map((option: { value: string }) => option.value)).toEqual(['active', 'taxi', 'drop'])

    mocks.selection = selection({ dropIds: ['a1'] })
    await act(async () => { screen.rerender(React.createElement(RookieDraftRoomScreen)) })
    sheet = selectionSheet()
    expect(sheetText(sheet)).toContain('Active roster 1 of 1')
    expect(sheetText(sheet)).toContain('Dropping Player a1')
    expect(confirm().props.disabled).toBe(false)
    await act(async () => confirm().props.onClick())
    expect(mocks.confirmSelection).toHaveBeenCalledTimes(1)
})

it('drops the rookie without touching the roster, and cancel changes nothing', async () => {
    mocks.nextMember = 'member'
    mocks.selection = selection({ destination: 'drop' })
    await act(async () => { screen = render(React.createElement(RookieDraftRoomScreen)) })
    const sheet = selectionSheet()
    expect(sheetText(sheet)).toContain('Released to waivers right away. The pick is still used.')
    expect(sheetText(sheet)).toContain('A rookie goes to waivers')
    expect(findAllMocks(sheet, 'Button').find((node) => node.props.title === 'Confirm pick')!.props.disabled).toBe(false)
    await act(async () => findAllMocks(sheet, 'Button').find((node) => node.props.title === 'Cancel')!.props.onClick())
    expect(mocks.cancelSelection).toHaveBeenCalledTimes(1)
    expect(mocks.confirmSelection).not.toHaveBeenCalled()
})

it('blocks a confirm once the pick on the clock moved to someone else', async () => {
    mocks.nextMember = 'other'
    mocks.selection = selection({ destination: 'drop' })
    await act(async () => { screen = render(React.createElement(RookieDraftRoomScreen)) })
    const sheet = selectionSheet()
    expect(sheetText(sheet)).toContain('This pick is no longer yours to make.')
    expect(findAllMocks(sheet, 'Button').find((node) => node.props.title === 'Confirm pick')!.props.disabled).toBe(true)
})

it('marks no team on the clock on a stopped draft board', async () => {
    mocks.status = 'cancelled'
    mocks.nextMember = 'other'
    mocks.activeTab = 'board'
    mocks.picks = [{ overallPick: 1, round: 1, pickInRound: 1, memberId: 'other', teamName: 'Beta', originalMemberId: 'other', originalTeamName: 'Beta',
        pickedAt: null, skippedAt: null, skipReason: null, timerExpiresAt: null, player: null, swap: null }]
    await act(async () => { screen = render(React.createElement(RookieDraftRoomScreen)) })
    let row!: RenderResult
    await act(async () => { row = render(findMock(screen.baseElement, 'VirtualList').props.renderItem({ item: mocks.picks[0] })) })
    try {
        const cells = textHosts(row.baseElement).map((node) => [node.textContent].flat().join(''))
        expect(cells).toEqual(['1', 'Beta', '—'])
    } finally { await act(async () => row.unmount()) }
})

it('shows who picks next after the team on the clock', async () => {
    mocks.nextMember = 'member'
    mocks.picks = [
        { overallPick: 1, round: 1, pickInRound: 1, memberId: 'member', teamName: 'Alpha', originalMemberId: 'other', originalTeamName: 'Beta', player: null, skippedAt: null },
        { overallPick: 2, round: 1, pickInRound: 2, memberId: 'other', teamName: 'Beta', originalMemberId: 'other', originalTeamName: 'Beta', player: null, skippedAt: null },
    ]
    await act(async () => { screen = render(React.createElement(RookieDraftRoomScreen)) })
    const upNext = textHosts(screen.baseElement).find((node) => [node.textContent].flat()[0] === 'Up next:')!
    expect(textHosts(upNext).find((node) => node !== upNext)!.textContent).toEqual(['Beta', ''])
})

it.each(['overflow', 'trim'] as const)('leaves the %s dialog without changing the required roster correction', async (kind) => {
    if (kind === 'overflow') mocks.overflow = { newPlayerName: 'Drafted Rookie' }
    else mocks.trimOverflow = { excess: 1, dropList: [] }
    await act(async () => { screen = render(React.createElement(RookieDraftRoomScreen)) })
    const dialog = findAllMocks(screen.baseElement, 'Sheet').find((node) => node.props.visible)
    expect(dialog).toBeDefined()
    const exit = findAllMocks(dialog!, 'Button').filter((node) => node.props['aria-label'] === 'Back to League')
    expect(exit).toHaveLength(1)
    await act(async () => exit[0].props.onClick())
    expect(mocks.dismissTo).toHaveBeenCalledWith('/league?tab=draft')
    await act(async () => dialog!.props.onClose())
    expect(mocks.dismissTo).toHaveBeenCalledTimes(2)
    expect(mocks.drop).not.toHaveBeenCalled()
    expect(mocks.trim).not.toHaveBeenCalled()
    await act(async () => { screen.rerender(React.createElement(RookieDraftRoomScreen)) })
    expect(findAllMocks(screen.baseElement, 'Sheet').filter((node) => node.props.visible)).toHaveLength(1)
})

it.each([['rookie', RookieDraftRoomScreen], ['auction', DraftRoomScreen]] as const)('waits for the initial read, then offers a way back from a missing room: %s', async (_name, Room) => {
    mocks.hasState = false; mocks.loading = true
    await act(async () => { screen = render(React.createElement(Room)) })
    expect(elements(screen.baseElement).filter((node) => node.textContent === 'Draft not found')).toHaveLength(0)
    expect(findAllMocks(screen.baseElement, 'LoadingState')).toHaveLength(1)
    mocks.loading = false
    await act(async () => screen.rerender(React.createElement(Room)))
    expect(elements(screen.baseElement).filter((node) => node.textContent === 'Draft not found')).toHaveLength(1)
    expect(elements(screen.baseElement).filter((node) => node.textContent === 'This draft is no longer available.')).toHaveLength(1)
    const buttons = findAllMocks(screen.baseElement, 'Button')
    expect(buttons.map(button => button.props.title)).toEqual(['Back to League'])
    await act(async () => buttons[0].props.onClick())
    expect(mocks.dismissTo).toHaveBeenCalledWith('/league?tab=draft')
})

it('offers retry for an initial draft read failure without claiming the room is missing', async () => {
    mocks.hasState = false; mocks.loadError = 'Draft read unavailable'
    await act(async () => { screen = render(React.createElement(RookieDraftRoomScreen)) })
    const banners = findAllMocks(screen.baseElement, 'ErrorBanner')
    expect(banners).toHaveLength(1)
    expect(banners[0].props.message).toContain('Could not load this draft')
    expect(elements(screen.baseElement).filter((node) => node.textContent === 'Draft not found')).toHaveLength(0)
    await act(async () => banners[0].props.onRetry())
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
    mocks.hasState = true; mocks.loadError = null
    await act(async () => screen.rerender(React.createElement(RookieDraftRoomScreen)))
    expect(findAllMocks(screen.baseElement, 'ErrorBanner')).toHaveLength(0)
})

it('does not call a failed prospect read an empty draft pool', async () => {
    mocks.prospectsLoadError = 'Prospects read unavailable'
    await act(async () => { screen = render(React.createElement(RookieDraftRoomScreen)) })
    const banners = findAllMocks(screen.baseElement, 'ErrorBanner')
    expect(banners).toHaveLength(1)
    expect(banners[0].props.message).toContain('Could not load prospects')
    expect(findMock(screen.baseElement, 'VirtualList').props.ListEmptyComponent).toBeNull()
    await act(async () => banners[0].props.onRetry())
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
    mocks.prospectsLoadError = null
    await act(async () => screen.rerender(React.createElement(RookieDraftRoomScreen)))
    expect(findAllMocks(screen.baseElement, 'ErrorBanner')).toHaveLength(0)
    expect(findMock(screen.baseElement, 'VirtualList').props.ListEmptyComponent).not.toBeNull()
})

it.each([['rookie', RookieDraftRoomScreen], ['auction', DraftRoomScreen]] as const)('returns from a draft by popping back to the league draft tab: %s', async (_name, Room) => {
    await act(async () => { screen = render(React.createElement(Room)) })
    for (let visit = 0; visit < 2; visit++) {
        await act(async () => findMock(screen.baseElement, 'DraftScreenHeader').props.onBack())
    }
    expect(mocks.dismissTo.mock.calls).toEqual([['/league?tab=draft'], ['/league?tab=draft']])
    expect(mocks.replace).not.toHaveBeenCalled()
})

it.each([false, true])("titles a rookie room with the draft calendar year, mock %s", async (isMock) => {
    mocks.seasonYear = 2028
    mocks.isMock = isMock
    await act(async () => { screen = render(React.createElement(RookieDraftRoomScreen)) })
    expect(findMock(screen.baseElement, 'DraftScreenHeader').props.title).toBe(isMock ? '2027 Mock Rookie Draft' : '2027 Rookie Draft')
})

it('keeps the trim dialog open with a loading notice and no drop choices while roster settings load', async () => {
    mocks.trimAwaitingLimits = true
    await act(async () => { screen = render(React.createElement(RookieDraftRoomScreen)) })
    const dialog = findAllMocks(screen.baseElement, 'Sheet').find((node) => node.props.visible)
    expect(dialog).toBeDefined()
    expect(elements(dialog!).filter((node) => node.textContent === 'Roster settings are loading. Drop choices return once the league limit is known.')).toHaveLength(1)
    expect(elements(dialog!).filter((node) => node.textContent === 'Select a player to drop:')).toHaveLength(0)
    expect(findAllMocks(dialog!, 'PressButton')).toHaveLength(0)
    expect(findAllMocks(dialog!, 'Button').map((node) => node.props['aria-label'])).toEqual(['Back to League'])
})

it.each([
    ['exercised', 'Swap used', 'Beta swapped picks with Alpha.'],
    ['unused', 'Swap not used', 'Beta kept its pick; the swap with Alpha was not better.'],
] as const)('labels a traded pick with its original team and a %s swap', async (status, label, description) => {
    let row!: RenderResult
    await act(async () => {
        row = render(React.createElement(RookiePickRow, {
            item: {
                overallPick: 5, round: 3, pickInRound: 1, memberId: 'beta', teamName: 'Beta', originalMemberId: 'alpha', originalTeamName: 'Alpha',
                pickedAt: null, skippedAt: null, skipReason: null, timerExpiresAt: null, player: null,
                swap: { status, holderMemberId: 'beta', holderTeamName: 'Beta', counterpartyMemberId: 'alpha', counterpartyTeamName: 'Alpha', side: 'counterparty' },
            },
            myMemberId: 'alpha',
            nextPick: null,
        }))
    })
    try {
        expect(textHosts(row.baseElement).some((node) => [node.textContent].flat().join('') === 'via Alpha')).toBe(true)
        const swap = textHosts(row.baseElement).filter((node) => [node.textContent].flat().join('') === label)
        expect(swap).toHaveLength(1)
        expect(labelOf(swap[0])).toBe(description)
    } finally { await act(async () => row.unmount()) }
})
