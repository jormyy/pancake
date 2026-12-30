// @vitest-environment happy-dom
import { boundary, bumpView } from '../helpers/screen-view-boundary'
import { homeHarness, homePayload } from '../helpers/home-view-fixture'
import { act } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { notifyLeagueChange, setLeagueChangesConnected } from '@/lib/league-changes'
import { cachedScreenView, invalidateScreenViews, saveScreenView } from '@/lib/cache/screen-cache'

const h = homeHarness()
const games = (status = 'InProgress', game_time = '2026-10-30T00:00:00Z') => [{ id: 'game', status, game_time, game_date: '2026-10-29' }]
const payload = (points = 200, slate = games()) => ({ ...homePayload(undefined, points), todaysGames: slate })
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const changedServer = () => {
    boundary.server = { version: '2', changes: [{ version: '2', topic: 'score', scope: { tables: ['matchup_totals'] }, created_at: '2026-10-30T01:00:00Z' }] }
    boundary.read.mockImplementation(async scope => {
        const next = { ...payload(12), context: { ...payload(12).context, version: '2' } }
        if (scope.params.section !== 'scores') return next
        return { section: 'scores', context: next.context, matchup: next.matchup, selectedDate: next.selectedDate,
            weekDays: next.weekDays, leagueMatchups: next.leagueMatchups, todaysGames: next.todaysGames,
            liveStats: {}, liveBasis: [], startedTeams: [], teamMatchups: {}, forecastStale: null }
    })
}
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    vi.setSystemTime('2026-10-30T01:00:00Z')
    setLeagueChangesConnected('league', false)
    boundary.read.mockResolvedValue(payload())
})
const connected = () => {
    notifyLeagueChange('league', { topic: 'version', version: '1', changes: [], scopes: null })
    setLeagueChangesConnected('league', true)
}

it('keeps Home stable for a season-average hint while preserving score corrections', async () => {
    await h.render(); connected()
    await act(async () => { notifyLeagueChange('league', { topic: 'score', scopes: null,
        details: [{ resource: 'averages', season_id: 'season' }] }) })
    await advance(250)
    expect(boundary.read).toHaveBeenCalledOnce()
    boundary.read.mockResolvedValue(payload(12))
    await act(async () => { notifyLeagueChange('league', { topic: 'score', scopes: null }) })
    await advance(250)
    expect(h.latest.matchup?.myPoints).toBe(12)
})

it('recovers a silently stale connected matchup through HTTP within twenty seconds', async () => {
    await h.render(); connected(); changedServer()
    await advance(19_999)
    expect(boundary.checks).not.toHaveBeenCalled()
    expect(h.latest.matchup?.myPoints).toBe(200)
    await advance(251)
    expect(boundary.checks).toHaveBeenCalledOnce()
    expect(h.latest.matchup?.myPoints).toBe(12)
    expect(boundary.read).toHaveBeenCalledTimes(2)
    expect(boundary.read.mock.lastCall?.[0].params.section).toBeUndefined()
})

it('rereads saved database scores every twenty seconds while public data is unavailable', async () => {
    await h.render(); connected()
    await advance(60_250)
    expect(boundary.checks).toHaveBeenCalledTimes(3)
    expect(boundary.read).toHaveBeenCalledTimes(4)
})

it.each(['score', 'stat', 'game', 'player_stats'] as const)('refetches a %s hint without a version packet within two seconds', async topic => {
    await h.render(); connected()
    boundary.read.mockResolvedValue(payload(12))
    await act(async () => { notifyLeagueChange('league', { topic, scopes: null }) })
    await advance(250)
    expect(h.latest.matchup?.myPoints).toBe(12)
    expect(boundary.checks).not.toHaveBeenCalled()
    expect(boundary.read).toHaveBeenCalledTimes(2)
})

it('coalesces score, stat, and version hints without invalidating saved Players', async () => {
    await h.render(); connected()
    const scope = { accountId: 'account', leagueId: 'league', screen: 'players' as const }
    saveScreenView(scope, { players: ['saved'] }, '1')
    boundary.read.mockResolvedValue(payload(12))
    await act(async () => {
        notifyLeagueChange('league', { topic: 'score', scopes: null })
        notifyLeagueChange('league', { topic: 'stat', scopes: null })
        bumpView('league', 'score', ['standings_current'])
    })
    await advance(250)
    expect(boundary.read).toHaveBeenCalledTimes(2)
    expect(cachedScreenView(scope)?.dirty).toBe(false)
    expect(h.latest.matchup?.myPoints).toBe(12)
})

it.each(['visibilitychange', 'focus', 'pageshow', 'online'])('bypasses connected cache authority on %s after a silent gap', async event => {
    await h.render(); connected(); changedServer()
    await act(async () => { (event === 'visibilitychange' ? document : window).dispatchEvent(new Event(event)) })
    await advance(250)
    expect(boundary.checks).toHaveBeenCalledOnce()
    expect(h.latest.matchup?.myPoints).toBe(12)
})

it('stops live checks while hidden and catches up immediately on return', async () => {
    await h.render(); connected()
    boundary.hidden = true
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    changedServer()
    await advance(120_000)
    expect(boundary.checks).not.toHaveBeenCalled()
    boundary.hidden = false
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await advance(250)
    expect(h.latest.matchup?.myPoints).toBe(12)
})

it('checks the version once when a cached Home returns from a hidden tab', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 16))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    await h.render(); connected()
    boundary.hidden = true
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await advance(20 * 60_000)
    changedServer()
    boundary.hidden = false
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await advance(250)
    expect(h.latest.matchup?.myPoints).toBe(12)
    expect(boundary.checks).toHaveBeenCalledOnce()
})

it('retries a failed foreground version check without waiting for the live timer', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 16))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await h.render(); connected()
    boundary.hidden = true
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    changedServer()
    boundary.checks.mockImplementationOnce(() => { throw new Error('temporary foreground outage') })
    boundary.hidden = false
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await advance(250)
    expect(h.latest.matchup?.myPoints).toBe(12)
    log.mockRestore()
})

it('does no recurring version checks with a final or empty slate', async () => {
    boundary.read.mockResolvedValue(payload(200, games('Final')))
    await h.render(); connected()
    await advance(10 * 60_000)
    expect(boundary.checks).not.toHaveBeenCalled()
    expect(boundary.read).toHaveBeenCalledOnce()
})

it('wakes at scheduled tipoff without polling throughout the quiet lead-in', async () => {
    boundary.read.mockResolvedValue(payload(200, games('Scheduled', '2026-10-30T01:01:00Z')))
    await h.render(); connected()
    await advance(59_999)
    expect(boundary.checks).not.toHaveBeenCalled()
    changedServer()
    await advance(251)
    expect(boundary.checks).toHaveBeenCalledOnce()
    expect(h.latest.matchup?.myPoints).toBe(12)
})

it('does not keep polling after the route unmounts', async () => {
    await h.render(); connected(); await h.unmount()
    await advance(60_000)
    expect(boundary.checks).not.toHaveBeenCalled()
})

it('retries version failures without clearing an otherwise usable cached view', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await h.render(); connected()
    boundary.checks.mockImplementationOnce(() => { throw new Error('temporary outage') })
    await advance(20_000)
    expect(h.latest.matchup?.myPoints).toBe(200)
    expect(boundary.read).toHaveBeenCalledOnce()
    changedServer()
    await advance(20_250)
    expect(h.latest.matchup?.myPoints).toBe(12)
    log.mockRestore()
})

it('stops the live guard as soon as a fresh view confirms all games are final', async () => {
    await h.render(); connected(); changedServer()
    boundary.read.mockResolvedValue(payload(12, games('Final')))
    await advance(20_250)
    const checks = boundary.checks.mock.calls.length
    await advance(120_000)
    expect(boundary.checks).toHaveBeenCalledTimes(checks)
})

it('watches current games while another day is selected and stops once the current slate ends', async () => {
    const today = '2026-10-29'
    const dated = (date: string, points: number) => ({ ...payload(points, date === today ? games() : []), selectedDate: date,
        weekDays: [{ date: today, dayLabel: 'Today', dateNum: 29, hasGames: true, isToday: true, playingTeams: ['BOS'] }] })
    boundary.read.mockImplementation(async scope => dated(String(scope.params.date), 200))
    boundary.games.mockResolvedValueOnce({ data: games(), error: null }).mockResolvedValue({ data: games('Final'), error: null })
    await h.render(); connected()
    await act(async () => { h.latest.setSelectedDate('2026-10-28') })
    await advance(0)
    expect(boundary.games).toHaveBeenCalledOnce()
    changedServer()
    boundary.read.mockImplementation(async scope => dated(String(scope.params.date), 12))
    await advance(20_250)
    expect(h.latest.matchup?.myPoints).toBe(12)
    expect(h.latest.selectedDate).toBe('2026-10-28')
    expect(boundary.games).toHaveBeenCalledTimes(2)
    const checks = boundary.checks.mock.calls.length
    await advance(60_000)
    expect(boundary.checks).toHaveBeenCalledTimes(checks)
})

it('marks inactive Home aliases dirty on a raw score hint without disturbing Players', async () => {
    await h.render(); connected()
    const other = { accountId: 'account', leagueId: 'league', screen: 'home' as const, params: { date: '2026-10-28' } }
    const players = { accountId: 'account', leagueId: 'league', screen: 'players' as const }
    saveScreenView(other, payload(), '1'); saveScreenView(players, { players: [] }, '1')
    await act(async () => { notifyLeagueChange('league', { topic: 'score', scopes: null }) })
    expect(cachedScreenView(other)?.dirty).toBe(true)
    expect(cachedScreenView(players)?.dirty).toBe(false)
})

it('validates a saved quiet matchup when an inactive route becomes focused', async () => {
    boundary.read.mockResolvedValue(payload(200, games('Final')))
    await h.render(); connected()
    boundary.focused = false; await h.render()
    changedServer()
    boundary.focused = true; await h.render()
    await advance(250)
    expect(h.latest.matchup?.myPoints).toBe(12)
})


it('uses the saved unfinished-game dates without another slate read', async () => {
    boundary.read.mockResolvedValue({ ...payload(), selectedDate: '2026-10-28', todaysGames: [], liveGames: games(),
        weekDays: [{ date: '2026-10-29', dayLabel: 'Today', dateNum: 29, hasGames: true, isToday: true, playingTeams: ['BOS'] }] })
    await h.render(); connected()
    expect(boundary.games).not.toHaveBeenCalled()
    await advance(20250)
    expect(boundary.checks).toHaveBeenCalledOnce()
})

// Live score broadcasts dispatch game and stat hints immediately before the version packet.
it('preserves section=scores partial Home reloads across game, stat, and version broadcast hints', async () => {
    const base = { ...payload(200), forecast: { stale: false, teams: [] }, myLineup: { ...payload(200).myLineup!, benchSlots: 5 } }
    boundary.read.mockImplementation(async scope => {
        if (scope.params.section !== 'scores') return base
        return { section: 'scores', context: { ...base.context, version: '2' }, matchup: { ...base.matchup!, myPoints: 214 },
            selectedDate: base.selectedDate, weekDays: base.weekDays, leagueMatchups: base.leagueMatchups,
            todaysGames: base.todaysGames, liveStats: {}, liveBasis: [], startedTeams: ['BOS'], teamMatchups: {}, forecastStale: true }
    })
    await h.render(); connected()
    expect(boundary.read).toHaveBeenCalledOnce()
    await act(async () => {
        notifyLeagueChange('league', { topic: 'game', scopes: null })
        notifyLeagueChange('league', { topic: 'stat', scopes: null })
        boundary.version = '2'
        boundary.changes = [{ version: '2', topic: 'game', scope: { topics: ['game', 'stat'], tables: ['nba_games', 'player_game_stats'] }, created_at: '2026-10-30T01:00:00Z' }]
        for (const listener of boundary.listeners.get('league') ?? []) listener({ version: boundary.version, changes: boundary.changes })
    })
    await advance(250)
    expect(boundary.read).toHaveBeenCalledTimes(2)
    expect(boundary.read.mock.lastCall?.[0].params.section).toBe('scores')
    expect(h.latest.matchup?.myPoints).toBe(214)
    expect(h.latest.myLineup?.benchSlots).toBe(5)
    expect(h.latest.forecastState.stale).toBe(true)
})

it('falls back to a full Home reload if a non-score invalidation already dirtied Home before score hints', async () => {
    const base = payload(200)
    const full = { ...payload(214), context: { ...base.context, version: '2' } }
    boundary.read.mockImplementation(async scope => {
        if (boundary.read.mock.calls.length === 1) return base
        if (scope.params.section === 'scores') {
            return { section: 'scores', context: { ...base.context, version: '2' }, matchup: { ...base.matchup!, myPoints: 214 },
                selectedDate: base.selectedDate, weekDays: base.weekDays, leagueMatchups: base.leagueMatchups,
                todaysGames: base.todaysGames, liveStats: {}, liveBasis: [], startedTeams: ['BOS'], teamMatchups: {}, forecastStale: null }
        }
        return full
    })
    await h.render(); connected()
    await act(async () => {
        invalidateScreenViews('league')
        notifyLeagueChange('league', { topic: 'game', scopes: null })
        boundary.version = '2'
        boundary.changes = [{ version: '2', topic: 'game', scope: { topics: ['game'], tables: ['nba_games'] }, created_at: '2026-10-30T01:00:01Z' }]
        for (const listener of boundary.listeners.get('league') ?? []) listener({ version: boundary.version, changes: boundary.changes })
    })
    await advance(250)
    expect(boundary.read).toHaveBeenCalledTimes(2)
    expect(boundary.read.mock.lastCall?.[0].params.section).toBeUndefined()
    expect(h.latest.matchup?.myPoints).toBe(214)
})

it('invalidates Home on earlier-week score hints during a multi-week matchup', async () => {
    const playoff = payload(200)
    playoff.context.weekNumber = 2
    playoff.matchup = { ...playoff.matchup!, weekNumber: 2, roundStartWeek: 1, roundEndWeek: 2 }
    boundary.read.mockResolvedValueOnce(playoff).mockResolvedValueOnce({ ...playoff, matchup: { ...playoff.matchup, myPoints: 205 } })
    await h.render(); connected()
    await act(async () => {
        notifyLeagueChange('league', { topic: 'score', scopes: [{ season_id: 'season', week: 1 }] })
    })
    await advance(250)
    expect(boundary.read).toHaveBeenCalledTimes(2)
    expect(h.latest.matchup?.myPoints).toBe(205)
})
