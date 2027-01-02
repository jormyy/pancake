// @vitest-environment happy-dom
import React from 'react'
import { act, type RenderResult } from '@testing-library/react'
import { renderDetached } from '@/tests/helpers/detached-render'
import { elements, a11yState, findAllByLabel, findByLabel, press, textHosts } from '@/tests/helpers/dom-tree'
import type { sendNow } from '@/tests/helpers/sending'
import { findAllMocks, findMock, type MockElement } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setTeamInView } from '@/lib/decision'
import { setLeagueChangesConnected } from '@/lib/league-changes'
import LineupScreen, { LineupEditor } from '@/components/screens/modals/lineup'
import type { LineupPlayer } from '@/lib/lineup'
import type { AssetLock } from '@/lib/locked-assets'

const mocks = vi.hoisted(() => ({
    context: { current: { id: 'member-a' }, currentLeague: { id: 'league-a' } as { id: string; timezone?: string; roster_size?: number; ir_slots?: number; taxi_slots?: number }, online: true, membershipValidated: false, membershipError: null as Error | null, refresh: vi.fn() },
    lineup: { starters: [] as { slotType: string; player: LineupPlayer | null }[], bench: [] as LineupPlayer[], benchSlots: 3 },
    setPin: vi.fn(), optimizeDate: vi.fn(), readNotices: vi.fn(), snapshot: false, today: '2026-10-11',
    readView: vi.fn(), hidden: false, dirty: false, listeners: new Map<() => void, string>(),
    rosterView: null as { lockedAssets: AssetLock[] } | null,
    freshness: 'fresh', games: [] as { home_team: string; away_team: string; status: string }[], startedTeams: new Set<string>(),
    teamMatchups: {} as Record<string, Record<string, { opponent: string; isHome: boolean }>>,
    enabled: false, setEnabled: vi.fn(), showAlert: vi.fn(), handleTap: vi.fn(), setSelected: vi.fn(),
    selection: null as { kind: 'starter' | 'bench'; index: number } | null, params: {} as { playerId?: string },
}))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('@/lib/navigation', () => ({ useLocalSearchParams: () => mocks.params, useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => mocks.context }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/hooks/use-lineup-actions', () => ({ useLineupActions: () => ({
    selected: mocks.selection, setSelected: mocks.setSelected, saving: false, autoSetModalVisible: true,
    setAutoSetModalVisible: vi.fn(), handleTap: mocks.handleTap, handleAutoSet: vi.fn(),
    sendSlots: (_decision: unknown, _target: string, send: (write: typeof sendNow) => Promise<unknown>) => send(act => act() as never),
}) }))
vi.mock('@/lib/cache/screen-cache', () => ({
    cachedScreenView: (scope: { screen: string }) => mocks.rosterView && scope.screen === 'roster'
        ? { dirty: false, value: mocks.rosterView } : { dirty: mocks.dirty },
    subscribeScreenView: (scope: { leagueId: string }, listener: () => void) => { mocks.listeners.set(listener, scope.leagueId); return () => { mocks.listeners.delete(listener) } },
    readScreenView: async (scope: { leagueId: string; params: { date: string } }) => {
        const lineup = await mocks.readView(scope)
        mocks.dirty = false
        return { context: { seasonId: `season-${scope.leagueId}`, weekNumber: 1, seasonYear: 2027, today: mocks.today },
            date: scope.params.date, weekDays: [{ date: '2026-10-11', playingTeams: [] }, { date: '2026-10-12', playingTeams: [] }],
            ir: [], taxi: [], ...lineup, optimizer: { enabled: mocks.enabled }, games: mocks.games, startedTeams: [...mocks.startedTeams], teamMatchups: mocks.teamMatchups[scope.params.date] ?? {},
        }
    },
}))
vi.mock('@/lib/lineup', () => ({ getLineupMoveTargetState: () => null }))
vi.mock('@/lib/lineup/pins', () => ({ setLineupPlayerPin: mocks.setPin, optimizeLineupDate: mocks.optimizeDate }))
vi.mock('@/lib/lineup/ir-notice-read', () => ({ readAutoIrNotices: mocks.readNotices }))
vi.mock('@/lib/lineup/optimizerSettings', () => ({ getLineupOptimizerEnabled: async () => mocks.enabled, setLineupOptimizerEnabled: mocks.setEnabled }))
vi.mock('@/lib/lineup/snapshot', () => ({ readLineupSnapshot: (_scope: unknown, date: string) => mocks.snapshot ? {
    context: { seasonId: 'season-league-a', weekNumber: 1, seasonYear: 2027, today: '2026-10-11' },
    date, days: [{ date, playingTeams: [] }], ...mocks.lineup, ir: [], taxi: [], optimizerEnabled: false,
} : null, saveLineupSnapshot: vi.fn(), discardLineupSnapshot: vi.fn(), updateLineupOptimizerSnapshot: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ readStoredAuthState: () => ({ session: { user: { id: 'user' } } }) }))
vi.mock('@/lib/session-cache-registry', () => ({ sessionOwner: () => null, sessionGeneration: () => 1, onSessionCachesCleared: vi.fn() }))
vi.mock('@/lib/shared/dates', () => ({ todayET: () => '2026-10-11', endOfETDayUTC: () => '2026-10-12T04:00:00Z' }))
vi.mock('@/lib/shared/season', () => ({ invalidateSeasonCache: vi.fn() }))
vi.mock('@/lib/shared/week', () => ({ invalidateWeekNumberCache: vi.fn() }))
vi.mock('@/lib/alert', () => ({ showAlert: mocks.showAlert }))
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => '' }))
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/DaySelector', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ DaySelector: mockHost('DaySelector') }) })
vi.mock('@/components/PosTag', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PosTag: mockHost('PosTag') }) })
vi.mock('@/components/Badge', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ InjuryBadge: mockHost('InjuryBadge') }) })
vi.mock('@/components/Motion', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PressButton: mockHost('PressButton'), MotionView: mockHost('MotionView') }) })
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button'), Page: mockHost('Page'), PageHeader: mockHost('PageHeader'), usePageMetrics: () => ({ padX: 16, usableWidth: 358, compact: true }) }) })
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ScreenErrorFallback', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScreenErrorFallback: mockHost('ScreenErrorFallback') }) })

function publishViewChange(leagueId: string, _change: unknown) {
    mocks.dirty = true
    for (const [listener, selected] of [...mocks.listeners]) if (selected === leagueId) listener()
}

describe.each([['screen', LineupScreen], ['inline', () => React.createElement(LineupEditor, { inline: true })]] as const)('%s lineup', (_mode, Component) => {
let screen: RenderResult
beforeEach(() => {
    vi.clearAllMocks(); setLeagueChangesConnected('league-a', false); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-11T12:00:00Z'))
    vi.stubGlobal('window', new EventTarget())
    const page = new EventTarget()
    Object.defineProperty(page, 'visibilityState', { get: () => mocks.hidden ? 'hidden' : 'visible' })
    vi.stubGlobal('document', page)
    mocks.snapshot = false; mocks.setPin.mockReset().mockResolvedValue({}); mocks.optimizeDate.mockReset().mockResolvedValue(undefined)
    mocks.readNotices.mockReset().mockResolvedValue({ enabled: true, notices: [] })
    mocks.today = '2026-10-11'
    mocks.teamMatchups = {}
    mocks.freshness = 'fresh'; mocks.games = []; mocks.startedTeams = new Set()
    mocks.hidden = false; mocks.dirty = false; mocks.listeners.clear()
    mocks.rosterView = null
    mocks.context.current = { id: 'member-a' }; mocks.context.currentLeague = { id: 'league-a' }; mocks.enabled = false
    mocks.context.membershipValidated = false; mocks.context.membershipError = null
    mocks.context.online = true
    mocks.selection = null; mocks.params = {}
    mocks.lineup = { starters: [{ slotType: 'PG', player: null }], bench: [], benchSlots: 3 }
    mocks.readView.mockReset().mockImplementation(async () => mocks.lineup)
})
afterEach(async () => { await act(async () => screen?.unmount()); setLeagueChangesConnected('league-a', false); vi.useRealTimers(); vi.unstubAllGlobals() })
const mount = async () => { await act(async () => { screen = renderDetached(React.createElement(Component)) }) }

const emptyRows = () => textHosts(screen.baseElement)
    .filter((node) => node.textContent === 'Empty bench slot')

const pinPlayer = (id: string, pin: LineupPlayer['lineupPin'] = null): LineupPlayer => ({
    playerId: id, rosterPlayerId: id, displayName: id, position: 'PG', eligiblePositions: ['PG'],
    nbaTeam: 'LAL', nbaId: null, injuryStatus: null, lineupPin: pin,
})
const pinButton = (label: string) => findByLabel(screen.baseElement, label) as HTMLButtonElement & MockElement
const tapPin = (label: string) => act(async () => pinButton(label).props.onClick({ stopPropagation: vi.fn() }))

it('shows Start, Auto and Bench for occupied active rows only', async () => {
    mocks.lineup = { starters: [{ slotType: 'PG', player: pinPlayer('Starter', 'start') }, { slotType: 'SG', player: null }],
        bench: [pinPlayer('Bench', 'bench')], benchSlots: 3 }
    mocks.readView.mockResolvedValue({ ...mocks.lineup, ir: [pinPlayer('IR')], taxi: [pinPlayer('Taxi')] })
    await mount()
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[role="radio"]')]).toHaveLength(6)
    expect(a11yState(pinButton('Pin Starter to start')).checked).toBe(true)
    expect(a11yState(pinButton('Set Starter to Auto')).checked).toBe(false)
    expect(a11yState(pinButton('Pin Bench to bench')).checked).toBe(true)
    expect(findAllByLabel(screen.baseElement, 'Lineup pin for IR')).toHaveLength(0)
    expect(findAllByLabel(screen.baseElement, 'Lineup pin for Taxi')).toHaveLength(0)
})

it('keeps Auto selected when older saved data has no pin field', async () => {
    const player = pinPlayer('Player')
    delete player.lineupPin
    mocks.lineup.bench = [player]
    await mount()
    expect(a11yState(pinButton('Set Player to Auto')).checked).toBe(true)
})

const notice = (overrides: Record<string, string> = {}) => ({
    playerId: 'p1', playerName: 'Injured Star', reason: 'ir_choice_uncertain', action: 'Choose who moves to IR', ...overrides,
})

it('shows Auto Lineup notices on first open without a pin change', async () => {
    mocks.readNotices.mockResolvedValue({ enabled: true, notices: [notice()] })
    await mount()
    await act(async () => {})
    const text = screen.baseElement.textContent
    expect(text).toContain('Injured Star')
    expect(text).toContain('Injured players are competing for the last IR spot and their return dates are unclear.')
    expect(text).toContain('Choose who moves to IR')
    expect(mocks.setPin).not.toHaveBeenCalled()
})

it('shows the notices again after the screen is closed and reopened', async () => {
    mocks.readNotices.mockResolvedValue({ enabled: true, notices: [notice()] })
    await mount()
    await act(async () => {})
    expect(screen.baseElement.textContent).toContain('Injured Star')
    await act(async () => screen.unmount())
    await mount()
    await act(async () => {})
    expect(screen.baseElement.textContent).toContain('Injured Star')
    expect(mocks.readNotices).toHaveBeenCalledTimes(2)
})

it('refreshes the notices after a pin change', async () => {
    mocks.lineup.bench = [pinPlayer('Bench')]
    mocks.readNotices.mockResolvedValueOnce({ enabled: true, notices: [] })
        .mockResolvedValue({ enabled: true, notices: [notice({ playerName: 'Fresh Notice' })] })
    await mount()
    await act(async () => {})
    expect(screen.baseElement.textContent).not.toContain('Fresh Notice')
    await tapPin('Pin Bench to start')
    await act(async () => {})
    expect(screen.baseElement.textContent).toContain('Fresh Notice')
})

it('shows nothing when Auto Lineup is disabled', async () => {
    mocks.readNotices.mockResolvedValue({ enabled: false, notices: [notice()] })
    await mount()
    await act(async () => {})
    expect(screen.baseElement.textContent).not.toContain('Roster needs your call')
})

it.each(['starter', 'bench'] as const)('replaces the pin control with the lock on locked %s rows', async kind => {
    const player = pinPlayer('Locked')
    if (kind === 'starter') mocks.lineup.starters = [{ slotType: 'PG', player }]
    else mocks.lineup.bench = [player]
    mocks.startedTeams = new Set(['LAL'])
    await mount()
    expect(findAllByLabel(screen.baseElement, 'Pin Locked to start')).toHaveLength(0)
    expect(elements(screen.baseElement).filter(node => (node.getAttribute('aria-label') ?? '').startsWith('Lineup pin for Locked'))).toHaveLength(0)
    expect(textHosts(screen.baseElement).some(node => node.textContent === 'LOCK')).toBe(true)
    expect(mocks.setPin).not.toHaveBeenCalled()
})

it.each(['past', 'offline', 'read-only'] as const)('disables pins when %s', async mode => {
    mocks.lineup.bench = [pinPlayer('Player')]
    if (mode === 'offline') { mocks.snapshot = true; mocks.context.online = false }
    await mount()
    if (mode === 'past') await act(async () => findMock(screen.baseElement, 'DaySelector').props.onSelect('2026-10-10'))
    if (mode === 'read-only') {
        mocks.readView.mockRejectedValueOnce(new Error('Unavailable'))
        await act(async () => publishViewChange('league-a', {}))
    }
    expect((pinButton('Pin Player to start') as HTMLButtonElement).disabled).toBe(true)
    await tapPin('Pin Player to start')
    expect(mocks.setPin).not.toHaveBeenCalled()
})

it('saves the selected date pin, optimizes it, then reloads without selecting the row', async () => {
    mocks.lineup.bench = [pinPlayer('Player')]
    await mount()
    await act(async () => findMock(screen.baseElement, 'DaySelector').props.onSelect('2026-10-12'))
    const reads = mocks.readView.mock.calls.length
    let finishPin!: () => void
    let finishOptimize!: () => void
    mocks.setPin.mockImplementationOnce(() => new Promise<void>(resolve => { finishPin = resolve }))
    mocks.optimizeDate.mockImplementationOnce(() => new Promise<void>(resolve => { finishOptimize = resolve }))
    const stopPropagation = vi.fn()
    await act(async () => pinButton('Pin Player to start').props.onClick({ stopPropagation }))
    expect(stopPropagation).toHaveBeenCalledOnce()
    expect(a11yState(pinButton('Pin Player to start')).checked).toBe(true)
    expect(a11yState(pinButton('Pin Player to bench')).checked).toBe(false)
    expect(mocks.setPin).toHaveBeenCalledExactlyOnceWith('league-a', 'Player', '2026-10-12', 'start')
    expect(mocks.optimizeDate).not.toHaveBeenCalled()
    expect(mocks.readView).toHaveBeenCalledTimes(reads)
    expect((pinButton('Pin Player to bench') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => finishPin())
    expect(mocks.optimizeDate).toHaveBeenCalledExactlyOnceWith('member-a', 'league-a', 'season-league-a', '2026-10-12')
    expect(mocks.readView).toHaveBeenCalledTimes(reads)
    mocks.lineup.bench = [pinPlayer('Player', 'start')]
    await act(async () => finishOptimize())
    expect(mocks.readView).toHaveBeenCalledTimes(reads + 1)
    expect(a11yState(pinButton('Pin Player to start')).checked).toBe(true)
    expect(mocks.handleTap).not.toHaveBeenCalled()
    await act(async () => await press(findByLabel(screen.baseElement, 'Bench Player')))
    expect(mocks.handleTap).toHaveBeenCalledExactlyOnceWith({ kind: 'bench', index: 0 })
})

it('shows the optimistic pin, then rolls it back and reports a failed pin save', async () => {
    mocks.lineup.bench = [pinPlayer('Player', 'bench')]
    await mount()
    const reads = mocks.readView.mock.calls.length
    let failPin!: (error: Error) => void
    mocks.setPin.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { failPin = reject }))
    await tapPin('Pin Player to start')
    expect(a11yState(pinButton('Pin Player to start')).checked).toBe(true)
    await act(async () => failPin(new Error('Rejected')))
    expect(a11yState(pinButton('Pin Player to bench')).checked).toBe(true)
    expect(a11yState(pinButton('Pin Player to start')).checked).toBe(false)
    expect((pinButton('Pin Player to start') as HTMLButtonElement).disabled).toBe(false)
    expect(mocks.showAlert).toHaveBeenCalledWith('Error', 'Rejected')
    expect(mocks.readView).toHaveBeenCalledTimes(reads)
    expect(mocks.optimizeDate).not.toHaveBeenCalled()
})

it('says a pin was saved when the league changes before the lineup follows it', async () => {
    mocks.lineup.bench = [pinPlayer('Player', 'bench')]
    await mount()
    const save = Promise.withResolvers<void>()
    mocks.setPin.mockReturnValueOnce(save.promise)
    setTeamInView('member-a')
    await tapPin('Pin Player to start')
    setTeamInView('member-b')
    await act(async () => save.resolve())
    expect(mocks.optimizeDate).not.toHaveBeenCalled()
    expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith('Setting saved', 'Player’s setting is saved, but your lineup did not update. Open your lineup to check it.')
})

it('suppresses dirty refetches between the pin and optimization then reconciles once', async () => {
    mocks.lineup.bench = [pinPlayer('Player', 'bench')]
    await mount()
    const reads = mocks.readView.mock.calls.length
    let finishPin!: () => void
    mocks.setPin.mockImplementationOnce(() => new Promise<void>(resolve => { finishPin = resolve }))
    await act(async () => pinButton('Pin Player to start').props.onClick({ stopPropagation: vi.fn() }))
    expect(a11yState(pinButton('Pin Player to start')).checked).toBe(true)
    await act(async () => publishViewChange('league-a', {}))
    expect(mocks.readView).toHaveBeenCalledTimes(reads)
    mocks.lineup.bench = [pinPlayer('Player', 'start')]
    await act(async () => finishPin())
    expect(mocks.optimizeDate).toHaveBeenCalledExactlyOnceWith('member-a', 'league-a', 'season-league-a', '2026-10-11')
    expect(mocks.readView).toHaveBeenCalledTimes(reads + 1)
    expect(a11yState(pinButton('Pin Player to start')).checked).toBe(true)
})

it('keeps the previous lineup visible while the next day loads', async () => {
    mocks.lineup.bench = [pinPlayer('Previous', 'bench')]
    await mount()
    expect(findAllByLabel(screen.baseElement, 'Bench Previous')).toHaveLength(1)
    let finish!: (value: typeof mocks.lineup) => void
    mocks.readView.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await act(async () => { findMock(screen.baseElement, 'DaySelector').props.onSelect('2026-10-12') })
    expect(findMock(screen.baseElement, 'DaySelector').props.selectedDate).toBe('2026-10-12')
    expect(findAllByLabel(screen.baseElement, 'Bench Previous')).toHaveLength(1)
    mocks.lineup = { starters: [], bench: [pinPlayer('Next', 'bench')], benchSlots: 3 }
    await act(async () => finish(mocks.lineup))
    expect(findAllByLabel(screen.baseElement, 'Bench Previous')).toHaveLength(0)
    expect(findAllByLabel(screen.baseElement, 'Bench Next')).toHaveLength(1)
})

it.each(['start', null] as const)('reloads the saved pin after optimization fails: %s', async pin => {
    mocks.lineup.bench = [pinPlayer('Player', 'bench')]
    await mount()
    await act(async () => findMock(screen.baseElement, 'DaySelector').props.onSelect('2026-10-12'))
    const reads = mocks.readView.mock.calls.length
    mocks.setPin.mockImplementationOnce(async () => { mocks.lineup.bench = [pinPlayer('Player', pin)] })
    mocks.optimizeDate.mockRejectedValueOnce(new Error('Optimization failed'))
    await tapPin(pin === 'start' ? 'Pin Player to start' : 'Set Player to Auto')
    expect(mocks.showAlert).toHaveBeenCalledWith('Error', 'Optimization failed')
    expect(mocks.readView).toHaveBeenCalledTimes(reads + 1)
    expect(mocks.readView).toHaveBeenLastCalledWith(expect.objectContaining({ params: { date: '2026-10-12' } }))
    expect(mocks.showAlert.mock.invocationCallOrder[0]).toBeLessThan(mocks.readView.mock.invocationCallOrder.at(-1)!)
    expect(a11yState(pinButton(pin === 'start' ? 'Pin Player to start' : 'Set Player to Auto')).checked).toBe(true)
    expect((pinButton('Pin Player to bench') as HTMLButtonElement).disabled).toBe(false)
})

it.each(['date', 'owner'] as const)('does not reload an old pin date after the %s changes', async change => {
    mocks.lineup.bench = [pinPlayer('Player', 'bench')]
    await mount()
    let failOptimize!: (error: Error) => void
    mocks.optimizeDate.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { failOptimize = reject }))
    await tapPin('Pin Player to start')
    if (change === 'date') await act(async () => findMock(screen.baseElement, 'DaySelector').props.onSelect('2026-10-12'))
    else {
        mocks.context.current = { id: 'member-b' }
        await act(async () => screen.rerender(React.createElement(Component)))
    }
    const reads = mocks.readView.mock.calls.length
    await act(async () => failOptimize(new Error('Optimization failed')))
    expect(mocks.readView).toHaveBeenCalledTimes(reads)
    if (change === 'owner') expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.stringContaining('your lineup did not update'))
    else expect(findMock(screen.baseElement, 'DaySelector').props.selectedDate).toBe('2026-10-12')
})

it.each([
    ['America/Los_Angeles', '2026-10-11'], ['Asia/Tokyo', '2026-10-12'],
])('reads and optimizes the league day in %s when clearing a pin through Auto', async (timezone, day) => {
    vi.setSystemTime(new Date('2026-10-12T04:21:00Z'))
    mocks.context.currentLeague.timezone = timezone
    mocks.today = day
    mocks.lineup.bench = [pinPlayer('Player', 'bench')]
    await mount()
    expect(mocks.readView).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ date: day }) }))
    await tapPin('Pin Player to bench')
    expect(mocks.setPin).not.toHaveBeenCalled()
    await tapPin('Set Player to Auto')
    expect(mocks.setPin).toHaveBeenCalledWith('league-a', 'Player', day, null)
    expect(mocks.optimizeDate).toHaveBeenCalledExactlyOnceWith('member-a', 'league-a', 'season-league-a', day)
})

it('shows Pinned, no slot only on an unlocked Start-pinned bench player', async () => {
    mocks.teamMatchups['2026-10-11'] = { LAL: { opponent: 'BOS', isHome: true } }
    mocks.lineup.starters = [{ slotType: 'PG', player: pinPlayer('Starter', 'start') }]
    mocks.lineup.bench = [pinPlayer('Pinned', 'start'), pinPlayer('Auto'), pinPlayer('Benched', 'bench')]
    await mount()
    const notes = () => textHosts(screen.baseElement).filter(node => node.textContent === 'Pinned, no slot')
    expect(notes()).toHaveLength(1)
    mocks.startedTeams = new Set(['LAL'])
    await act(async () => publishViewChange('league-a', {}))
    expect(notes()).toHaveLength(0)
})

it.each([
    ['Out', true, 'Pinned, but Out'],
    ['OUT', false, 'Pinned, but Out'],
    ['IR', true, 'Pinned, but Out'],
    ['ir-lt', false, 'Pinned, but Out'],
    ['Ir+', true, 'Pinned, but Out'],
    [null, false, 'Pinned, no game'],
    ['Questionable', false, 'Pinned, no game'],
    ['Doubtful', true, 'Pinned, no slot'],
    ['Questionable', true, 'Pinned, no slot'],
    [null, true, 'Pinned, no slot'],
] as const)('explains a benched Start pin with injury %s and game %s', async (injuryStatus, hasGame, note) => {
    mocks.lineup.bench = [{ ...pinPlayer('Player', 'start'), injuryStatus }]
    if (hasGame) mocks.teamMatchups['2026-10-11'] = { LAL: { opponent: 'BOS', isHome: true } }
    await mount()
    const notes = () => textHosts(screen.baseElement)
        .map(node => node.textContent).filter(text => typeof text === 'string' && text.startsWith('Pinned,'))
    expect(notes()).toEqual([note])
    mocks.startedTeams = new Set(['LAL'])
    await act(async () => publishViewChange('league-a', {}))
    expect(notes()).toEqual([])
})

it('uses the selected day to explain a pin when the game schedule changes', async () => {
    mocks.lineup.bench = [pinPlayer('Player', 'start')]
    mocks.teamMatchups['2026-10-11'] = { LAL: { opponent: 'BOS', isHome: true } }
    await mount()
    const notes = () => textHosts(screen.baseElement).map(node => node.textContent)
    expect(notes()).toContain('Pinned, no slot')
    await act(async () => findMock(screen.baseElement, 'DaySelector').props.onSelect('2026-10-12'))
    expect(notes()).toContain('Pinned, no game')
    expect(notes()).not.toContain('Pinned, no slot')
})

it('shows each configured bench place on an entirely empty team', async () => {
    await mount()
    expect(emptyRows()).toHaveLength(3)
})

it('keeps occupied bench rows and every remaining place', async () => {
    mocks.lineup.bench = [{ playerId: 'player', rosterPlayerId: 'roster-player', displayName: 'Bench Player', position: 'PG', eligiblePositions: ['PG'], nbaTeam: null, nbaId: null, injuryStatus: null }]
    await mount()
    expect(elements(screen.baseElement).filter((node) => node.getAttribute('aria-label') === 'Bench Bench Player')).toHaveLength(1)
    expect(emptyRows()).toHaveLength(2)
})

it.each(['trade', 'claim'] as const)('allows starter and bench placement with a pending %s reservation', async (sourceKind) => {
    const reserved: LineupPlayer & { assetLocks: AssetLock[] } = { playerId: 'reserved', rosterPlayerId: 'reserved-roster', displayName: 'Reserved Player',
        position: 'PG', eligiblePositions: ['PG'], nbaTeam: 'LAL', nbaId: null, injuryStatus: null,
        assetLocks: [{ assetKind: 'player', assetId: 'reserved', sourceKind, sourceId: 'reservation', reason: `Locked by ${sourceKind}` }] }
    mocks.lineup.starters = [{ slotType: 'PG', player: reserved }]
    mocks.lineup.bench = [{ ...reserved, playerId: 'bench', displayName: 'Reserved Bench' }]
    await mount()
    for (const [label, selection] of [['PG Reserved Player', { kind: 'starter', index: 0 }], ['Bench Reserved Bench', { kind: 'bench', index: 0 }]] as const) {
        const row = findByLabel(screen.baseElement, label)
        expect((row as HTMLButtonElement).disabled).toBe(false)
        expect(a11yState(row).disabled).toBe(false)
        expect(row.querySelector('button')).toBeNull()
        await act(async () => await press(row))
        expect(mocks.handleTap).toHaveBeenLastCalledWith(selection)
        mocks.selection = selection
        await act(async () => screen.rerender(React.createElement(Component)))
        expect(a11yState(findByLabel(screen.baseElement, label)).selected).toBe(true)
        expect(mocks.setSelected).not.toHaveBeenCalledWith(null)
    }
    expect(findAllByLabel(screen.baseElement, 'Asset locked')).toHaveLength(0)
    expect(findAllByLabel(screen.baseElement, `Locked by a pending ${sourceKind === 'trade' ? 'trade' : 'waiver claim'}`)).toHaveLength(2)
    expect(findAllMocks(screen.baseElement, 'Switch')).toHaveLength(0)
})

it.each(['trade', 'claim'] as const)('preselects a reserved %s player opened from the roster', async (sourceKind) => {
    const player = { playerId: 'reserved', rosterPlayerId: 'reserved-roster', displayName: 'Reserved Player',
        position: 'PG', eligiblePositions: ['PG'], nbaTeam: null, nbaId: null, injuryStatus: null,
        assetLocks: [{ assetKind: 'player' as const, assetId: 'reserved', sourceKind, sourceId: 'reservation', reason: 'Locked by reservation' }] }
    mocks.lineup.bench = [player]
    mocks.params = { playerId: 'reserved' }
    await mount()
    expect(mocks.setSelected).toHaveBeenCalledWith({ kind: 'bench', index: 0 })
})

it('shows reservation icons on read-only IR and Taxi rows', async () => {
    const player = { playerId: 'reserve', rosterPlayerId: 'reserve-roster', displayName: 'Reserve Player',
        position: 'PG', eligiblePositions: ['PG'], nbaTeam: null, nbaId: null, injuryStatus: null,
        assetLocks: [{ assetKind: 'player' as const, assetId: 'reserve', sourceKind: 'trade' as const, sourceId: 'trade', reason: 'Locked by trade' }] }
    mocks.readView.mockImplementationOnce(async () => ({ ...mocks.lineup, ir: [player], taxi: [player] }))
    await mount()
    expect(findAllByLabel(screen.baseElement, 'IR Reserve Player')).toHaveLength(1)
    expect(findAllByLabel(screen.baseElement, 'Taxi Reserve Player')).toHaveLength(1)
    expect(findAllByLabel(screen.baseElement, 'Asset locked')).toHaveLength(0)
    expect(findAllByLabel(screen.baseElement, 'Locked by a pending trade')).toHaveLength(2)
})

it('reads pending asset locks from the cached roster view without a roster fetch', async () => {
    mocks.lineup.bench = [pinPlayer('Cached Locked')]
    mocks.context.membershipValidated = true
    mocks.rosterView = { lockedAssets: [{ assetKind: 'player', assetId: 'Cached Locked', sourceKind: 'trade', sourceId: 'trade', reason: 'Locked by trade' }] }
    await mount()
    expect(findAllByLabel(screen.baseElement, 'Locked by a pending trade')).toHaveLength(1)
})

it.each(['starter', 'bench'])('keeps game-time locks on a reserved %s', async (kind) => {
    const player: LineupPlayer & { assetLocks: AssetLock[] } = { playerId: 'reserved', rosterPlayerId: 'reserved-roster', displayName: 'Started Player',
        position: 'PG', eligiblePositions: ['PG'], nbaTeam: 'LAL', nbaId: null, injuryStatus: null,
        assetLocks: [{ assetKind: 'player', assetId: 'reserved', sourceKind: 'trade', sourceId: 'trade', reason: 'Locked by trade' }] }
    if (kind === 'starter') mocks.lineup.starters = [{ slotType: 'PG', player }]
    else mocks.lineup.bench = [player]
    mocks.startedTeams = new Set(['LAL'])
    await mount()
    const row = findByLabel(screen.baseElement, `${kind === 'starter' ? 'PG' : 'Bench'} Started Player`)
    expect((row as HTMLButtonElement).disabled).toBe(true)
    expect(a11yState(row).disabled).toBe(true)
    expect(textHosts(screen.baseElement).some(node => node.textContent === 'LOCK')).toBe(true)
    expect(findAllByLabel(screen.baseElement, 'Asset locked')).toHaveLength(0)
})

it('uses the new day capacity after switching dates', async () => {
    await mount()
    mocks.lineup = { starters: [], bench: [], benchSlots: 2 }
    await act(async () => findMock(screen.baseElement, 'DaySelector').props.onSelect('2026-10-12'))
    expect(emptyRows()).toHaveLength(2)
    expect(mocks.readView).toHaveBeenLastCalledWith(expect.objectContaining({ params: { date: '2026-10-12' } }))
    expect(findMock(screen.baseElement, 'DaySelector').props.selectedDate).toBe('2026-10-12')
})

it('keeps a fresh lineup on focus and rechecks stale or failed reads', async () => {
    await mount()
    const reads = mocks.readView.mock.calls.length
    for (let cycle = 0; cycle < 3; cycle++) {
        await act(async () => { window.dispatchEvent(new Event('focus')) })
        mocks.hidden = true; await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
        mocks.hidden = false; await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    }
    expect(mocks.readView).toHaveBeenCalledTimes(reads)
    mocks.readView.mockRejectedValueOnce(new Error('503'))
    await act(async () => { await vi.advanceTimersByTimeAsync(300_000); window.dispatchEvent(new Event('focus')) })
    expect(mocks.readView).toHaveBeenCalledTimes(reads + 1)
    mocks.lineup.benchSlots = 2
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(emptyRows()).toHaveLength(2)
    expect(mocks.readView).toHaveBeenCalledTimes(reads + 2)
})

it('revalidates fresh lineup capacity after league settings change', async () => {
    await mount()
    const reads = mocks.readView.mock.calls.length
    mocks.context.currentLeague = { id: 'league-a', roster_size: 21, ir_slots: 2, taxi_slots: 3 }
    mocks.lineup.benchSlots = 4
    await act(async () => { screen.rerender(React.createElement(Component)) })
    expect(mocks.readView).toHaveBeenCalledTimes(reads + 1)
    expect(emptyRows()).toHaveLength(4)
})

it('catches up missed lineup changes and ignores a disposed owner', async () => {
    await mount()
    const reconnect = () => publishViewChange('league-a', { topic: 'catchup', scopes: null })
    mocks.lineup.benchSlots = 2
    await act(async () => { reconnect(); await vi.advanceTimersByTimeAsync(200) })
    expect(emptyRows()).toHaveLength(2)
    expect(mocks.readView).toHaveBeenLastCalledWith(expect.objectContaining({ screen: 'lineup', leagueId: 'league-a', memberId: 'member-a' }))
    mocks.context.current = { id: 'member-b' }
    mocks.context.currentLeague = { id: 'league-b' }
    await act(async () => { screen.rerender(React.createElement(Component)) })
    const previousReads = mocks.readView.mock.calls.length
    await act(async () => { reconnect(); await vi.advanceTimersByTimeAsync(200) })
    expect(mocks.readView).toHaveBeenCalledTimes(previousReads)
})

it('omits a bench section when the league has no bench places', async () => {
    mocks.lineup.benchSlots = 0
    await mount()
    expect(emptyRows()).toHaveLength(0)
    expect(elements(screen.baseElement).filter((node) => node.getAttribute('aria-label') === 'Bench')).toHaveLength(0)
})

it('omits starters when the league has no starter places', async () => {
    mocks.lineup.starters = []
    await mount()
    expect(elements(screen.baseElement).filter((node) => node.getAttribute('aria-label') === 'Starters')).toHaveLength(0)
})


it('removes a player after a compact deletion hint and stops the old league observer', async () => {
    mocks.lineup.bench = [{ playerId: 'player', rosterPlayerId: 'roster-player', displayName: 'Bench Player',
        position: 'PG', eligiblePositions: ['PG'], nbaTeam: null, nbaId: null, injuryStatus: null }]
    await mount()
    expect(elements(screen.baseElement).filter(node => node.getAttribute('aria-label') === 'Bench Bench Player')).toHaveLength(1)
    mocks.lineup = { starters: [], bench: [], benchSlots: 3 }
    await act(async () => { publishViewChange('league-a', { topic: 'lineup', scopes: [{ season_id: 'season-league-a', member_id: 'member-a', date: '2026-10-11' }] }); await vi.advanceTimersByTimeAsync(200) })
    expect(elements(screen.baseElement).filter(node => node.getAttribute('aria-label') === 'Bench Bench Player')).toHaveLength(0)
    expect(mocks.readView).toHaveBeenLastCalledWith(expect.objectContaining({ screen: 'lineup', leagueId: 'league-a', memberId: 'member-a' }))
    mocks.context.current = { id: 'member-b' }
    mocks.context.currentLeague = { id: 'league-b' }
    await act(async () => { screen.rerender(React.createElement(Component)) })
    const previousReads = mocks.readView.mock.calls.length
    await act(async () => { publishViewChange('league-a', { topic: 'catchup', scopes: null }); await vi.advanceTimersByTimeAsync(200) })
    expect(mocks.readView).toHaveBeenCalledTimes(previousReads)
})


it('does not repeat the read when an equal league context object arrives', async () => {
    await mount()
    mocks.context.currentLeague = { ...mocks.context.currentLeague }
    await act(async () => screen.rerender(React.createElement(Component)))
    expect(mocks.readView).toHaveBeenCalledOnce()
})

it('retries a failed view through the visible retry control', async () => {
    await mount()
    mocks.readView.mockRejectedValueOnce(new Error('Unavailable'))
    await act(async () => {
        publishViewChange('league-a', { topic: 'lineup', scopes: null })
        await vi.advanceTimersByTimeAsync(200)
    })
    mocks.lineup.benchSlots = 4
    await act(async () => await press(findByLabel(screen.baseElement, 'Retry selected lineup day')))
    expect(emptyRows()).toHaveLength(4)
    expect(mocks.readView).toHaveBeenCalledTimes(3)
})


it('loads one complete view without waiting for legacy table readiness', async () => {
    Object.assign(window, { WebSocket: function WebSocket() {} })
    await mount()
    expect(mocks.readView).toHaveBeenCalledOnce()
    expect(emptyRows()).toHaveLength(3)
})

it('releases a held initial read on suspension and ignores its late result', async () => {
    let release!: (value: typeof mocks.lineup) => void
    mocks.readView.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    await mount()
    mocks.hidden = true
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    mocks.lineup = { starters: [], bench: [], benchSlots: 6 }
    mocks.hidden = false
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(emptyRows()).toHaveLength(6)
    await act(async () => { release({ starters: [], bench: [], benchSlots: 2 }) })
    expect(emptyRows()).toHaveLength(6)
    expect(mocks.readView).toHaveBeenCalledTimes(2)
})

it('starts a fresh read after reconnecting instead of joining the read that going offline replaced', async () => {
    let release!: (value: typeof mocks.lineup) => void
    mocks.readView.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    await mount()
    mocks.context.online = false
    await act(async () => screen.rerender(React.createElement(Component)))
    mocks.lineup = { starters: [], bench: [], benchSlots: 6 }
    mocks.context.online = true
    await act(async () => screen.rerender(React.createElement(Component)))
    expect(mocks.readView).toHaveBeenCalledTimes(2)
    expect(emptyRows()).toHaveLength(6)
    await act(async () => { release({ starters: [], bench: [], benchSlots: 2 }) })
    expect(emptyRows()).toHaveLength(6)
})


it('waits for league identity before deciding that the lineup is empty', async () => {
    mocks.context.current = null as unknown as typeof mocks.context.current
    mocks.context.currentLeague = null as unknown as typeof mocks.context.currentLeague
    await mount()
    expect(screen.baseElement.textContent).not.toContain('No active lineup yet.')
    mocks.context.current = { id: 'member-a' }
    mocks.context.currentLeague = { id: 'league-a' }
    await act(async () => screen.rerender(React.createElement(Component)))
    expect(emptyRows()).toHaveLength(3)
})


it('shows a settled missing league without calling it an empty lineup', async () => {
    mocks.context.current = null as unknown as typeof mocks.context.current
    mocks.context.currentLeague = null as unknown as typeof mocks.context.currentLeague
    mocks.context.membershipValidated = true
    await mount()
    expect(screen.baseElement.textContent).toContain('No active league.')
    expect(screen.baseElement.textContent).not.toContain('No active lineup yet.')
})

it('keeps a loaded lineup when membership validation alone changes', async () => {
    await mount()
    const reads = mocks.readView.mock.calls.length
    mocks.context.membershipValidated = true
    await act(async () => screen.rerender(React.createElement(Component)))
    expect(mocks.readView).toHaveBeenCalledTimes(reads)
})

it('shows the first lineup only after the complete server view arrives', async () => {
    let finish!: (value: typeof mocks.lineup) => void
    mocks.readView.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await mount()
    expect(emptyRows()).toHaveLength(0)
    await act(async () => finish(mocks.lineup))
    expect(emptyRows()).toHaveLength(3)
})

it('keeps final-game players locked after their live label ends', async () => {
    const player = { playerId: 'player', rosterPlayerId: 'roster-player', displayName: 'Locked Player', position: 'PG', eligiblePositions: ['PG'], nbaTeam: 'DEN', nbaId: null, injuryStatus: null }
    mocks.lineup.starters = [{ slotType: 'PG', player }]
    mocks.startedTeams = new Set(['DEN'])
    mocks.games = [{ home_team: 'DEN', away_team: 'LAL', status: 'Final' }]
    await mount()
    const row = findByLabel(screen.baseElement, 'PG Locked Player')
    expect((row as HTMLButtonElement).disabled).toBe(true)
    expect(textHosts(screen.baseElement).some(node => node.textContent === 'LOCK')).toBe(true)
})


it('shows every configured empty starter, IR, and taxi place', async () => {
    mocks.context.currentLeague = { id: 'league-a', roster_size: 20, ir_slots: 2, taxi_slots: 3 }
    await mount()
    expect(findAllByLabel(screen.baseElement, 'Empty PG slot')).toHaveLength(1)
    expect(findAllByLabel(screen.baseElement, 'Empty ir slot')).toHaveLength(2)
    expect(findAllByLabel(screen.baseElement, 'Empty taxi slot')).toHaveLength(3)
    expect(emptyRows()).toHaveLength(3)
})

})

vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: undefined }) }))
