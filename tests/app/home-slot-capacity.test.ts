// @vitest-environment happy-dom
import React from 'react'
import { act, fireEvent, type RenderResult } from '@testing-library/react'
import { renderDetached } from '@/tests/helpers/detached-render'
import { elements, findByTestId, findAllByLabel, findByLabel, textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LineupPlayer } from '@/lib/lineup'
import { saveHomeGameDisplay } from '@/lib/home-surface'
import { clearSessionCaches } from '@/lib/session-cache-registry'
import HomeScreen from '@/app/(tabs)/index'
import { OtherMatchups } from '@/components/OtherMatchups'
import type { LeagueWeekMatchup } from '@/lib/scoring'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/OtherMatchups', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/OtherMatchups')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, OtherMatchups: spyComponent('OtherMatchups', original.OtherMatchups) }
})
vi.mock('@/components/ui/ScrollArea', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/ui/ScrollArea')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, ScrollArea: spyComponent('ScrollArea', original.ScrollArea) }
})
vi.mock('@/hooks/use-league-day', () => ({ useLeagueDay: () => '2026-10-11' }))

vi.mock('@/components/MatchupForecastSummary', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ MatchupForecastSummary: mockHost('MatchupForecastSummary') }) })

const mocks = vi.hoisted(() => ({
    push: vi.fn(),
    leagueMatchups: [] as LeagueWeekMatchup[],
    lineup: { starters: [{ slotType: 'PG', player: null as LineupPlayer | null }], bench: [] as LineupPlayer[], benchSlots: 3, ir: [], taxi: [] },
    league: { id: 'league', roster_size: 20, ir_slots: 2, taxi_slots: 2 },
    refreshHome: vi.fn(async () => {}), refreshAnnouncements: vi.fn(async () => {}),
    setSelectedDate: vi.fn(), loadLineups: vi.fn(),
    selectedDate: '2026-10-11', lineupError: false, matchupFailed: false,
    freshness: 'fresh',
    announcementsLoaded: true,
    announcements: [] as { id: string; body: string; league_id: string; published_at: string; author_member_id: string | null }[],
    games: [] as { home_team: string; away_team: string; status: string }[],
}))
vi.mock('@/components/WeekOffNotice', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ WeekOffNotice: mockHost('WeekOffNotice') }) })
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({ push: mocks.push }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    memberships: [{ id: 'member' }], current: { id: 'member' }, currentLeague: mocks.league, membershipValidated: false,
}) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user' }, loading: false }) }))
vi.mock('@/hooks/use-matchup-data', () => ({ useMatchupData: () => ({
    refresh: mocks.refreshHome,
    announcements: { announcements: mocks.announcements, loaded: mocks.announcementsLoaded, refreshing: false, refresh: mocks.refreshAnnouncements },
    forecastState: { forecast: null, pending: false, error: false, stale: false },
    liveSnapshot: { todaysGames: mocks.games, freshness: mocks.freshness, liveStats: new Map(), startedTeams: new Set(), liveTeams: new Set(), teamMatchups: new Map() },
    matchup: mocks.matchupFailed ? null : { myMemberId: 'member', seasonId: 'season', seasonYear: 2027, weekNumber: 1 },
    error: mocks.matchupFailed ? 'Failed to fetch' : null, matchupLoading: false,
    leagueMatchups: mocks.leagueMatchups, weekDays: [{ date: '2026-10-11' }, { date: '2026-10-12' }], selectedDate: mocks.selectedDate,
    myLineup: mocks.lineupError ? null : mocks.lineup, oppLineup: mocks.lineupError ? null : mocks.lineup, lineupError: mocks.lineupError,
    setSelectedDate: mocks.setSelectedDate, loadLineups: mocks.loadLineups, matchupRef: { current: { id: 'matchup' } },
}) }))
vi.mock('@/hooks/use-draft-room-launcher', () => ({ useDraftRoomLauncher: () => ({ openDraftRoom: vi.fn() }) }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/score-breakdown', () => ({ lineupStatColumns: () => [] }))
vi.mock('@/lib/shared/dates', () => ({ todayET: () => '2026-10-11' }))
vi.mock('@/lib/format', () => ({ countLabel: String, formatAvgPoints: String, formatPoints: String }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Page: mockHost('Page'), ErrorBanner: mockHost('ErrorBanner'), usePageMetrics: () => ({ padX: 16, usableWidth: 358 }) }) })
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/components/NoLeagueState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ NoLeagueState: mockHost('NoLeagueState') }) })
vi.mock('@/components/ScoreCard', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScoreCard: mockHost('ScoreCard') }) })
vi.mock('@/components/DaySelector', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ DaySelector: mockHost('DaySelector') }) })
vi.mock('@/components/ScoreBreakdownSheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScoreBreakdownSheet: mockHost('ScoreBreakdownSheet') }) })
vi.mock('@/components/player/MatchupPlayerSheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ MatchupPlayerSheet: mockHost('MatchupPlayerSheet') }) })
vi.mock('@/components/MatchupRow', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ MatchupColumnHeader: mockHost('MatchupColumnHeader'), MatchupRow: mockHost('MatchupRow'), statLineupWidth: () => 800 }) })
vi.mock('@/components/Motion', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PressButton: mockHost('PressButton'), MotionView: mockHost('MotionView') }) })
vi.mock('@/components/ScreenErrorFallback', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScreenErrorFallback: mockHost('ScreenErrorFallback') }) })

let screen: RenderResult
beforeEach(() => {
    vi.clearAllMocks()
    mocks.leagueMatchups = []
    mocks.announcementsLoaded = true
    mocks.announcements = []
    mocks.selectedDate = '2026-10-11'
    mocks.lineupError = false
    mocks.matchupFailed = false
    clearSessionCaches()
    mocks.freshness = 'fresh'
    mocks.games = []
    mocks.lineup = { ...mocks.lineup, starters: [{ slotType: 'PG', player: null }] }
    mocks.lineup.benchSlots = 3
    mocks.lineup.bench = []
    mocks.league.ir_slots = 2
    mocks.league.taxi_slots = 2
})
afterEach(async () => { await act(async () => screen?.unmount()) })
const mount = async (details = true) => {
    await act(async () => { screen = renderDetached(React.createElement(HomeScreen)) })
    if (details && [...screen.baseElement.querySelectorAll<HTMLElement>('[aria-label="Toggle matchup details"]')].length) await act(async () => fireEvent.click(screen.baseElement.querySelector<HTMLElement>('[aria-label="Toggle matchup details"]')!))
}
const rows = (slot: string) => findAllMocks(screen.baseElement, 'MatchupRow').filter((node) => node.props.slotType === slot)

const populatedStarters = () => {
    mocks.lineup.starters = [{ slotType: 'PG', player: {
        rosterPlayerId: 'roster', playerId: 'player', displayName: 'Player', position: 'PG',
        eligiblePositions: ['PG'], nbaTeam: 'LAL', injuryStatus: null, nbaId: null,
    } }]
}

it('shows the BE template count instead of deriving bench places from roster size', async () => {
    await mount()
    expect(rows('PG')).toHaveLength(0)
    expect(findByLabel(screen.baseElement, 'No lineups set this day').textContent).toBe('No lineups set this day')
    expect(rows('BE')).toHaveLength(3)
    expect(rows('IR')).toHaveLength(2)
    expect(rows('TX')).toHaveLength(2)
})

it('omits reserve sections with zero configured places', async () => {
    mocks.lineup.starters = []
    mocks.lineup.benchSlots = 0
    mocks.league.ir_slots = 0
    mocks.league.taxi_slots = 0
    await mount()
    expect(rows('PG')).toHaveLength(0)
    expect(textHosts(screen.baseElement).filter((node) => node.textContent === 'Starters')).toHaveLength(0)
    expect(rows('BE')).toHaveLength(0)
    expect(rows('IR')).toHaveLength(0)
    expect(rows('TX')).toHaveLength(0)
})

it('hides the bench fraction without a lineup and never shows an over-capacity fraction', async () => {
    populatedStarters()
    const player = mocks.lineup.starters[0].player!
    mocks.lineup.bench = [player]
    await mount()
    const counts = () => textHosts(screen.baseElement).map(node => node.textContent)
    expect(counts()).toContain('1/3')
    mocks.lineup = { ...mocks.lineup, starters: [{ slotType: 'PG', player: null }] }
    await act(async () => screen.rerender(React.createElement(HomeScreen)))
    expect(counts()).not.toContain('1/3')
    populatedStarters()
    mocks.lineup = { ...mocks.lineup, bench: Array(4).fill(player) }
    await act(async () => screen.rerender(React.createElement(HomeScreen)))
    expect(counts()).not.toContain('4/3')
    expect(rows('BE')).toHaveLength(4)
})

it('shows the first matchup with complete game data and retains it through revalidation', async () => {
    populatedStarters()
    mocks.freshness = 'refreshing'
    await mount()
    expect(rows('PG')).toHaveLength(0)
    mocks.freshness = 'fresh'
    mocks.games = [{ home_team: 'DEN', away_team: 'LAL', status: 'InProgress' }]
    await act(async () => screen.rerender(React.createElement(HomeScreen)))
    expect(rows('PG')).toHaveLength(1)
    mocks.freshness = 'refreshing'
    await act(async () => screen.rerender(React.createElement(HomeScreen)))
    expect(rows('PG')).toHaveLength(1)
    expect(rows('PG')[0].props.liveTeams).toEqual(new Set(['DEN', 'LAL']))
})

it('shows a recent complete game display during the initial live refresh', async () => {
    populatedStarters()
    mocks.freshness = 'refreshing'
    saveHomeGameDisplay(JSON.stringify(['user', 'league', 'member', 'season', undefined]), '2026-10-11', '["player"]', {
        todaysGames: [{ id: 'game', nba_game_id: '0022700001', game_date: '2026-10-11', home_team: 'DEN', away_team: 'LAL', home_score: 10, away_score: 9, status: 'InProgress', game_status_text: 'Q1' }],
        liveStats: new Map(), startedTeams: new Set(['DEN', 'LAL']), teamMatchups: new Map([['DEN', { opponent: 'LAL', isHome: true }]]),
    })
    await mount()
    expect(rows('PG')).toHaveLength(1)
    expect(rows('PG')[0].props.liveTeams).toEqual(new Set(['DEN', 'LAL']))
    mocks.freshness = 'fresh'
    mocks.games = [{ home_team: 'DEN', away_team: 'LAL', status: 'Final' }]
    await act(async () => screen.rerender(React.createElement(HomeScreen)))
    expect(rows('PG')).toHaveLength(1)
    expect(rows('PG')[0].props.liveTeams.size).toBe(0)
})

it('leaves lineup auto-set to Roster, not the Home matchup', async () => {
    populatedStarters()
    await mount()
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[aria-label="Open auto-set lineup options"]')]).toHaveLength(0)
    expect(findAllMocks(screen.baseElement, 'AutoSetModal')).toHaveLength(0)
})

it('replaces old rows with one error and leaves the day selector active', async () => {
    populatedStarters()
    await mount()
    expect(rows('PG')).toHaveLength(1)
    mocks.lineupError = true
    mocks.selectedDate = '2026-10-12'
    await act(async () => screen.rerender(React.createElement(HomeScreen)))
    expect(rows('PG')).toHaveLength(0)
    expect(findAllMocks(screen.baseElement, 'ErrorBanner')).toHaveLength(1)
    const selector = findMock(screen.baseElement, 'DaySelector')
    expect(selector.props.selectedDate).toBe('2026-10-12')
    const boundary = elements(screen.baseElement).filter(node => node.tagName === 'DIV' && 'inert' in node.props)[0]
    expect(boundary?.props.inert).toBe(false)
    await act(async () => { await selector.props.onSelect('2026-10-11') })
    expect(mocks.setSelectedDate).toHaveBeenCalledWith('2026-10-11')
    expect(mocks.loadLineups).not.toHaveBeenCalled()
})

it('retries the failed lineup load for the current matchup and selected day', async () => {
    populatedStarters()
    mocks.lineupError = true
    mocks.selectedDate = '2026-10-12'
    await mount()
    expect(rows('PG')).toHaveLength(0)
    const banner = findMock(screen.baseElement, 'ErrorBanner')
    await act(async () => { await banner.props.onRetry() })
    expect(mocks.loadLineups).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ myMemberId: 'member', seasonId: 'season', weekNumber: 1 }),
        '2026-10-12',
    )
    expect(mocks.setSelectedDate).not.toHaveBeenCalled()
})

it('keeps a warm matchup visible and omits announcements when their read finishes', async () => {
    mocks.announcementsLoaded = false
    await mount()
    expect(findAllMocks(screen.baseElement, 'ScoreCard')).toHaveLength(1)
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[data-testid="home-announcement"]')]).toHaveLength(0)
    mocks.announcements = [{ id: 'newest', body: 'Set your lineup today.', league_id: 'league', published_at: new Date().toISOString(), author_member_id: 'commissioner' }]
    mocks.announcementsLoaded = true
    await act(async () => screen.rerender(React.createElement(HomeScreen)))
    expect(findAllMocks(screen.baseElement, 'ScoreCard')).toHaveLength(1)
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[data-testid="home-announcement"]')]).toHaveLength(0)
})

// The page scroller's host, which receives the browser's scroll and touch events.
const pageScroller = () => findByTestId(screen.baseElement, 'matchup-page-scroll')
const scrollPageTo = (y: number) => pageScroller().props.onScroll({ currentTarget: { scrollLeft: 0, scrollTop: y, clientWidth: 390, clientHeight: 700, scrollWidth: 390, scrollHeight: 2000 } })
const pullPage = async (distance: number) => act(async () => {
    const scroll = pageScroller()
    scroll.props.onTouchStart({ touches: [{ pageX: 100, pageY: 100 }] })
    scroll.props.onTouchMove({ touches: [{ pageX: 100, pageY: 100 + distance }] })
    scroll.props.onTouchEnd()
})

it('pulls fresh Home data without remounting the loaded matchup', async () => {
    await mount()
    const card = findMock(screen.baseElement, 'ScoreCard')
    await pullPage(100)
    expect(mocks.refreshHome).toHaveBeenCalledOnce()
    expect(mocks.refreshAnnouncements).not.toHaveBeenCalled()
    expect(findMock(screen.baseElement, 'ScoreCard')).toBe(card)
})

it('refreshes Home from the web pull gesture', async () => {
    await mount()
    await pullPage(100)
    expect(mocks.refreshHome).toHaveBeenCalledOnce()
    expect(mocks.refreshAnnouncements).not.toHaveBeenCalled()
})

it('scrolls instead of refreshing when the pull starts below the top of Home', async () => {
    await mount()
    await act(async () => scrollPageTo(300))
    await pullPage(100)
    expect(mocks.refreshHome).not.toHaveBeenCalled()
    await act(async () => scrollPageTo(0))
    await pullPage(100)
    expect(mocks.refreshHome).toHaveBeenCalledOnce()
})

it('renders the cached score card offline without an announcement read', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    mocks.announcementsLoaded = false
    try {
        await mount()
        expect(findAllMocks(screen.baseElement, 'ScoreCard')).toHaveLength(1)
    } finally { vi.unstubAllGlobals() }
})

it('keeps the first Home layout when a later announcement read returns a banner', async () => {
    await mount()
    const card = findMock(screen.baseElement, 'ScoreCard')
    mocks.announcements = [{ id: 'late', body: 'Arrived later.', league_id: 'league', published_at: new Date().toISOString(), author_member_id: 'commissioner' }]
    await act(async () => screen.rerender(React.createElement(HomeScreen)))
    expect(findMock(screen.baseElement, 'ScoreCard')).toBe(card)
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[data-testid="home-announcement"]')]).toHaveLength(0)
})

it('keeps announcements off Home after pull refresh without remounting the matchup', async () => {
    await mount()
    const card = findMock(screen.baseElement, 'ScoreCard')
    mocks.refreshAnnouncements.mockImplementationOnce(async () => {
        mocks.announcements = [{ id: 'pull', body: 'Returned by pull refresh.', league_id: 'league', published_at: new Date().toISOString(), author_member_id: 'commissioner' }]
    })
    await pullPage(100)
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[data-testid="home-announcement"]')]).toHaveLength(0)
    expect(findMock(screen.baseElement, 'ScoreCard')).toBe(card)
})

it('keeps announcements off Home when it returns to the foreground', async () => {
    const page = new EventTarget()
    let hidden = false
    Object.defineProperty(page, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' })
    vi.stubGlobal('document', page)
    try {
        await mount()
        const card = findMock(screen.baseElement, 'ScoreCard')
        mocks.refreshAnnouncements.mockImplementationOnce(async () => {
            mocks.announcements = [{ id: 'foreground', body: 'Returned in the foreground.', league_id: 'league', published_at: new Date().toISOString(), author_member_id: 'commissioner' }]
        })
        hidden = true
        await act(async () => { page.dispatchEvent(new Event('visibilitychange')) })
        hidden = false
        await act(async () => { page.dispatchEvent(new Event('visibilitychange')) })
        expect(mocks.refreshAnnouncements).not.toHaveBeenCalled()
        expect([...screen.baseElement.querySelectorAll<HTMLElement>('[data-testid="home-announcement"]')]).toHaveLength(0)
        expect(findMock(screen.baseElement, 'ScoreCard')).toBe(card)
    } finally {
        await act(async () => screen.unmount())
        vi.unstubAllGlobals()
    }
})

it('previews a tapped player, links to the profile, and points to the scoring sheet', async () => {
    populatedStarters()
    mocks.push.mockClear()
    await mount()
    const row = rows('PG')[0]
    const player = row.props.myPlayer
    const preview = () => findMock(screen.baseElement, 'MatchupPlayerSheet')
    expect(preview().props.player).toBeNull()
    await act(async () => row.props.onOpenPlayer(player))
    expect(preview().props.player).toBe(player)
    expect(mocks.push).not.toHaveBeenCalled()
    await act(async () => preview().props.onOpenPage(player))
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith({ pathname: '/player/[id]', params: { id: player.playerId } })
    await act(async () => preview().props.onClose())
    expect(preview().props.player).toBeNull()
    expect(findMock(screen.baseElement, 'ScoreBreakdownSheet').props.visible).toBe(false)
    await act(async () => row.props.onOpenDetails({ myPlayer: player, oppPlayer: row.props.oppPlayer, slotType: 'PG' }))
    expect(findMock(screen.baseElement, 'ScoreBreakdownSheet').props.visible).toBe(true)
    expect(mocks.push).toHaveBeenCalledTimes(1)
})

it('shows the matchup and lineup immediately without daily cards or a toggle', async () => {
    await mount(false)
    const types = elements(screen.baseElement).filter(node => typeof node.tagName === 'STRING').map(node => String(node.type))
    expect(types).toContain('ScoreCard')
    expect(types).not.toContain('InlineLineupEditor')
    expect(types).not.toContain('DailyWaivers')
    expect(types).not.toContain('TimelineEntry')
    expect(types).not.toContain('Scoreboard')
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('[aria-label="Toggle matchup details"]')]).toHaveLength(0)
    expect(rows('BE')).toHaveLength(3)
})

it('keeps the score header day strip and rows inside one vertical scroller', async () => {
    await act(async () => { screen = renderDetached(React.createElement(HomeScreen)) })
    const scrollers = instancesOf('ScrollArea')
    expect(scrollers).toHaveLength(1)
    expect(findAllMocks(scrollers[0], 'ScoreCard')).toHaveLength(1)
    expect(findAllMocks(scrollers[0], 'DaySelector')).toHaveLength(1)
    expect(findAllMocks(scrollers[0], 'MatchupRow').length).toBeGreaterThan(0)
})

it('places the current week strip below the lineup and opens a read-only matchup', async () => {
    mocks.leagueMatchups = [{ id: 'other-matchup', homeMemberId: 'a', awayMemberId: 'b', homeTeamName: 'Owls', awayTeamName: 'Foxes', homePoints: 12, awayPoints: 10, isMine: false, isFinalized: false }]
    await mount()
    const scroll = screen.baseElement.querySelector<HTMLElement>('[data-testid="matchup-page-scroll"]')!
    const strip = scroll.findByType(OtherMatchups)
    expect(strip.props.matchups).toEqual(mocks.leagueMatchups)
    expect(findAllByLabel(scroll, 'Open Owls versus Foxes')).toHaveLength(1)
    await act(async () => strip.props.onOpen('other-matchup'))
    expect(mocks.push).toHaveBeenCalledWith({ pathname: '/(modals)/matchup', params: { matchupId: 'other-matchup', date: '2026-10-11' } })
})

vi.mock('@/lib/timezone', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/timezone')>(), todayLeague: () => '2026-10-11' }))

it('does not ask Home matchup rows to show lineup pin tags', async () => {
    populatedStarters()
    mocks.lineup.starters[0].player!.lineupPin = 'start'
    await mount()
    expect(rows('PG')[0].props.showLineupPins).toBeUndefined()
})

it('leaves the retry to the matchup error card when the matchup itself failed', async () => {
    mocks.lineupError = true
    mocks.matchupFailed = true
    await mount(false)
    expect(findAllMocks(screen.baseElement, 'ErrorBanner')).toHaveLength(0)
    const card = findAllMocks(screen.baseElement, 'EmptyState').find(node => node.props.message === "Couldn't load your matchup")
    expect(card?.props.actionLabel).toBe('Retry')
})
