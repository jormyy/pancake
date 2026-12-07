import { boundary } from '../helpers/screen-view-boundary'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import { useMatchupData } from '@/hooks/use-matchup-data'
import type { LiveSnapshot } from '@pancake/core'
const clock = vi.hoisted(() => ({ calls: [] as { status?: string | null; statusText?: string | null }[] }))
vi.mock('@/lib/game-clock', async importOriginal => {
    const actual = await importOriginal<typeof import('@/lib/game-clock')>()
    return { ...actual, gameClockLabel: (input: Parameters<typeof actual.gameClockLabel>[0]) => { clock.calls.push(input); return actual.gameClockLabel(input) } }
})
const liveSource = vi.hoisted(() => ({ snapshot: null as LiveSnapshot | null, active: true }))
vi.mock('@/hooks/use-public-live-snapshot', () => ({
    usePublicLiveSnapshot: (_date: string, _games: unknown[], enabled: boolean) => ({
        snapshot: liveSource.snapshot,
        snapshots: liveSource.snapshot ? [liveSource.snapshot] : [],
        active: enabled && liveSource.active,
        mode: liveSource.snapshot?.mode,
    }),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
beforeEach(() => { liveSource.snapshot = null; liveSource.active = true })

const player = (playerId: string, nbaTeam: string) => ({ rosterPlayerId: playerId, playerId, displayName: playerId, position: 'PG', eligiblePositions: ['PG'], nbaTeam, injuryStatus: null, nbaId: null })

it('formats each shared game clock once for every player on both sides', async () => {
    boundary.read.mockResolvedValue({
        context: { version: '1', league: { timezone: 'America/New_York' } }, matchup: {},
        myLineup: { starters: [player('mine-a', 'BOS'), player('mine-b', 'LAL')], bench: [], ir: [], taxi: [] },
        oppLineup: { starters: [player('opp-a', 'NYK'), player('opp-b', 'GSW')], bench: [], ir: [], taxi: [] },
        todaysGames: [
            { id: 'a', home_team: 'BOS', away_team: 'NYK', status: 'InProgress', game_status_text: 'Q1 8:42' },
            { id: 'b', home_team: 'LAL', away_team: 'GSW', status: 'InProgress', game_status_text: 'Q2 3:00' },
        ],
        teamMatchups: {}, liveStats: {}, startedTeams: [],
    })
    clock.calls.length = 0
    let latest: ReturnType<typeof useMatchupData> | null = null
    const Probe = () => { latest = useMatchupData({ id: 'member' }, { id: 'account' }, { id: 'league' }); return null }
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(Probe)) })
    expect(boundary.read).toHaveBeenCalledTimes(1)
    const perGame = new Map<string, number>()
    for (const call of clock.calls) perGame.set(call.statusText ?? '', (perGame.get(call.statusText ?? '') ?? 0) + 1)
    expect(perGame.size).toBe(2)
    expect(new Set(perGame.values()).size).toBe(1)
    expect(clock.calls.length).toBe(2 * Math.max(...perGame.values()))
    const matchups = latest!.liveSnapshot.teamMatchups
    expect(matchups.get('BOS')?.statusLabel).toBe('Q1 8:42')
    expect(matchups.get('NYK')?.statusLabel).toBe('Q1 8:42')
    expect(matchups.get('LAL')?.statusLabel).toBe('Q2 3:00')
    expect(matchups.get('GSW')?.statusLabel).toBe('Q2 3:00')
    expect(matchups.get('BOS')?.statusLabel).toBe(matchups.get('NYK')?.statusLabel)
    expect(matchups.get('LAL')?.statusLabel).toBe(matchups.get('GSW')?.statusLabel)
    await act(async () => screen.unmount())
})

const statusGames = [
    { id: 'live', home_team: 'BOS', away_team: 'NYK', status: 'InProgress', game_status_text: 'Q1 8:42' },
    { id: 'final', home_team: 'LAL', away_team: 'GSW', status: 'Final', game_status_text: 'Final' },
    { id: 'scheduled', home_team: 'MIA', away_team: 'CHI', status: 'Scheduled', game_status_text: null, game_time: '2026-10-28T23:00:00Z' },
]

const statusPayload = (extra: Record<string, unknown> = {}) => ({
    context: { version: '1', league: { timezone: 'America/New_York' } }, matchup: {},
    myLineup: { starters: [], bench: [], ir: [], taxi: [] },
    oppLineup: { starters: [], bench: [], ir: [], taxi: [] },
    todaysGames: statusGames, teamMatchups: {}, liveStats: {}, startedTeams: [], ...extra,
})

it('suppresses in-progress clocks while offline and keeps final and tip times', async () => {
    boundary.read.mockResolvedValue(statusPayload())
    let latest: ReturnType<typeof useMatchupData> | null = null
    const Probe = () => { latest = useMatchupData({ id: 'member' }, { id: 'account' }, { id: 'league' }); return null }
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(Probe)) })
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusLabel).toBe('Q1 8:42')
    await act(async () => screen.unmount())
    boundary.online = false
    await act(async () => { screen = create(React.createElement(Probe)) })
    expect(latest!.liveSnapshot.freshness).toBe('offline')
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusLabel).toBeNull()
    expect(latest!.liveSnapshot.teamMatchups.get('NYK')?.statusLabel).toBeNull()
    expect(latest!.liveSnapshot.teamMatchups.get('LAL')?.statusLabel).toBe('Final')
    expect(latest!.liveSnapshot.teamMatchups.get('MIA')?.statusLabel).toMatch(/7:00/)
    await act(async () => screen.unmount())
})

it('restores the live clock after a stale feed recovers with an unchanged status text', async () => {
    boundary.read.mockResolvedValue(statusPayload())
    let latest: ReturnType<typeof useMatchupData> | null = null
    const Probe = () => { latest = useMatchupData({ id: 'member' }, { id: 'account' }, { id: 'league' }); return null }
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(Probe)) })
    await act(async () => screen.unmount())

    boundary.online = false
    await act(async () => { screen = create(React.createElement(Probe)) })
    expect(latest!.liveSnapshot.freshness).toBe('offline')
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusText).toBe('Q1 8:42')
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusLabel).toBeNull()
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.clockUnavailable).toBe(true)

    boundary.online = true
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusText).toBe('Q1 8:42')
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusLabel).toBe('Q1 8:42')
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.clockUnavailable).not.toBe(true)

    boundary.online = false
    await act(async () => { window.dispatchEvent(new Event('offline')) })
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusText).toBe('Q1 8:42')
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusLabel).toBeNull()
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.clockUnavailable).toBe(true)
    await act(async () => screen.unmount())
})

it('suppresses in-progress clocks when the live feed is delayed', async () => {
    boundary.read.mockResolvedValue(statusPayload({
        liveBasis: [{ id: 'matchup', homeMemberId: 'home', awayMemberId: 'away', homePoints: 0, awayPoints: 0, finalized: false, ready: false, players: [] }],
    }))
    let latest: ReturnType<typeof useMatchupData> | null = null
    const Probe = () => { latest = useMatchupData({ id: 'member' }, { id: 'account' }, { id: 'league' }); return null }
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(Probe)) })
    expect(latest!.liveSnapshot.freshness).toBe('failed')
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusLabel).toBeNull()
    expect(latest!.liveSnapshot.teamMatchups.get('NYK')?.statusLabel).toBeNull()
    expect(latest!.liveSnapshot.teamMatchups.get('LAL')?.statusLabel).toBe('Final')
    expect(latest!.liveSnapshot.teamMatchups.get('MIA')?.statusLabel).toMatch(/7:00/)
    await act(async () => screen.unmount())
})

const unavailableGames = [
    { id: 'countdown', home_team: 'BOS', away_team: 'NYK', status: 'InProgress', game_status_text: 'Q1 8:42' },
    { id: 'period', home_team: 'LAL', away_team: 'GSW', status: 'InProgress', game_status_text: 'Q2' },
    { id: 'half', home_team: 'MIA', away_team: 'CHI', status: 'InProgress', game_status_text: 'Halftime' },
    { id: 'final', home_team: 'DAL', away_team: 'HOU', status: 'Final', game_status_text: 'Final' },
    { id: 'scheduled', home_team: 'PHX', away_team: 'SAC', status: 'Scheduled', game_status_text: null, game_time: '2026-10-28T23:00:00Z' },
    { id: 'delayed', home_team: 'CLE', away_team: 'DET', status: 'InProgress', game_status_text: 'Delayed' },
    { id: 'postponed', home_team: 'UTA', away_team: 'POR', status: 'InProgress', game_status_text: 'Postponed' },
]

const gamesPayload = (extra: Record<string, unknown> = {}) => ({
    context: { version: '1', league: { timezone: 'America/New_York' } }, matchup: {},
    myLineup: { starters: [], bench: [], ir: [], taxi: [] },
    oppLineup: { starters: [], bench: [], ir: [], taxi: [] },
    todaysGames: unavailableGames, teamMatchups: {}, liveStats: {}, startedTeams: [], ...extra,
})

async function mountMatchupData(payload: unknown) {
    boundary.read.mockResolvedValue(payload)
    let latest: ReturnType<typeof useMatchupData> | null = null
    const Probe = () => { latest = useMatchupData({ id: 'member' }, { id: 'account' }, { id: 'league' }); return null }
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(Probe)) })
    return { get latest() { return latest! }, screen }
}

it('marks every in-progress game without a verified clock while offline', async () => {
    const first = await mountMatchupData(gamesPayload())
    await act(async () => first.screen.unmount())
    boundary.online = false
    const { latest, screen } = await mountMatchupData(gamesPayload())
    expect(latest.liveSnapshot.freshness).toBe('offline')
    const matchups = latest.liveSnapshot.teamMatchups
    for (const team of ['BOS', 'NYK', 'LAL', 'GSW', 'MIA', 'CHI']) {
        expect(matchups.get(team)).toMatchObject({ statusLabel: null, clockUnavailable: true })
    }
    expect(matchups.get('DAL')).toMatchObject({ statusLabel: 'Final' })
    expect(matchups.get('HOU')).toMatchObject({ statusLabel: 'Final' })
    expect(matchups.get('DAL')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('HOU')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('PHX')?.statusLabel).toMatch(/7:00/)
    expect(matchups.get('PHX')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('CLE')).toMatchObject({ statusLabel: 'Delayed' })
    expect(matchups.get('UTA')).toMatchObject({ statusLabel: 'Postponed' })
    expect(matchups.get('CLE')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('UTA')?.clockUnavailable).not.toBe(true)
    await act(async () => screen.unmount())
})

it('marks in-progress countdown, period, and halftime games when the feed is delayed', async () => {
    const { latest, screen } = await mountMatchupData(gamesPayload({
        liveBasis: [{ id: 'matchup', homeMemberId: 'home', awayMemberId: 'away', homePoints: 0, awayPoints: 0, finalized: false, ready: false, players: [] }],
    }))
    expect(latest.liveSnapshot.freshness).toBe('failed')
    const matchups = latest.liveSnapshot.teamMatchups
    for (const team of ['BOS', 'NYK', 'LAL', 'GSW', 'MIA', 'CHI']) {
        expect(matchups.get(team)).toMatchObject({ statusLabel: null, clockUnavailable: true })
    }
    expect(matchups.get('DAL')).toMatchObject({ statusLabel: 'Final' })
    expect(matchups.get('DAL')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('PHX')?.statusLabel).toMatch(/7:00/)
    expect(matchups.get('PHX')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('CLE')).toMatchObject({ statusLabel: 'Delayed' })
    expect(matchups.get('UTA')).toMatchObject({ statusLabel: 'Postponed' })
    expect(matchups.get('CLE')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('UTA')?.clockUnavailable).not.toBe(true)
    await act(async () => screen.unmount())
})

it('keeps verified partial-feed periods and settled statuses intact', async () => {
    const { latest, screen } = await mountMatchupData(gamesPayload())
    const matchups = latest.liveSnapshot.teamMatchups
    expect(matchups.get('BOS')).toMatchObject({ statusLabel: 'Q1 8:42' })
    expect(matchups.get('NYK')).toMatchObject({ statusLabel: 'Q1 8:42' })
    expect(matchups.get('LAL')).toMatchObject({ statusLabel: 'Q2' })
    expect(matchups.get('GSW')).toMatchObject({ statusLabel: 'Q2' })
    expect(matchups.get('BOS')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('NYK')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('LAL')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('GSW')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('DAL')).toMatchObject({ statusLabel: 'Final' })
    expect(matchups.get('DAL')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('PHX')?.statusLabel).toMatch(/7:00/)
    expect(matchups.get('PHX')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('CLE')).toMatchObject({ statusLabel: 'Delayed' })
    expect(matchups.get('UTA')).toMatchObject({ statusLabel: 'Postponed' })
    expect(matchups.get('CLE')?.clockUnavailable).not.toBe(true)
    expect(matchups.get('UTA')?.clockUnavailable).not.toBe(true)
    await act(async () => screen.unmount())
})

const gameRow = (statusText: string | null, status = 'InProgress') => ({ id: 'a', home_team: 'BOS', away_team: 'NYK', status, game_status_text: statusText })
const gamePayload = (statusText: string | null, extra: Record<string, unknown> = {}) => gamesPayload({ todaysGames: [gameRow(statusText)], ...extra })

async function mountLive(payload: unknown, startOnline = true) {
    boundary.online = startOnline
    boundary.read.mockResolvedValue(payload)
    let latest: ReturnType<typeof useMatchupData> | null = null
    let leagueId = 'league'
    const Probe = () => { latest = useMatchupData({ id: 'member' }, { id: 'account' }, { id: leagueId }); return null }
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(Probe)) })
    const settle = async () => { await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)) }) }
    return {
        get latest() { return latest! },
        screen,
        async offline() { boundary.online = false; await act(async () => { window.dispatchEvent(new Event('offline')) }) },
        async online(next?: unknown) { if (next) boundary.read.mockResolvedValue(next); boundary.online = true; await act(async () => { window.dispatchEvent(new Event('online')) }); await settle() },
        async refreshWith(next: unknown) { boundary.read.mockResolvedValue(next); await act(async () => { await latest!.refresh() }) },
        async setLeague(id: string, next: unknown) { leagueId = id; boundary.read.mockResolvedValue(next); await act(async () => { screen.update(React.createElement(Probe)) }); await settle() },
        async setDate(date: string) { await act(async () => { latest!.setSelectedDate(date) }); await settle() },
    }
}

it('keeps a last-known period through an outage and restores the live clock on recovery', async () => {
    const h = await mountLive(gamePayload('Q1 8:42'))
    const bos = () => h.latest.liveSnapshot.teamMatchups.get('BOS')
    expect(bos()).toMatchObject({ statusLabel: 'Q1 8:42' })
    expect(bos()?.lastKnownPeriod).toBeUndefined()
    await h.offline()
    expect(h.latest.liveSnapshot.freshness).toBe('offline')
    expect(bos()).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q1' })
    await h.online(gamePayload('Q1 7:15'))
    await h.refreshWith(gamePayload('Q1 7:15'))
    expect(bos()).toMatchObject({ statusLabel: 'Q1 7:15' })
    expect(bos()?.lastKnownPeriod).toBeUndefined()
    await act(async () => h.screen.unmount())
})

it('advances a halftime last-known period to the latest verified quarter', async () => {
    const h = await mountLive(gamePayload('Halftime'))
    const bos = () => h.latest.liveSnapshot.teamMatchups.get('BOS')
    expect(bos()).toMatchObject({ statusLabel: 'Half' })
    await h.offline()
    expect(bos()).toMatchObject({ statusLabel: null, lastKnownPeriod: 'Half' })
    await h.online(gamePayload('Q3 11:20'))
    await h.refreshWith(gamePayload('Q3 11:20'))
    expect(bos()).toMatchObject({ statusLabel: 'Q3 11:20' })
    await h.offline()
    expect(bos()).toMatchObject({ statusLabel: null, lastKnownPeriod: 'Q3' })
    await act(async () => h.screen.unmount())
})

it.each(['Q1 8:42', 'Halftime', null])('never infers a last-known period when the screen starts in an outage (%s)', async statusText => {
    const first = await mountLive(gamePayload(statusText))
    await act(async () => first.screen.unmount())
    const h = await mountLive(gamePayload(statusText), false)
    const bos = () => h.latest.liveSnapshot.teamMatchups.get('BOS')
    expect(bos()).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    await h.online(gamePayload('Q2 3:00'))
    await h.refreshWith(gamePayload('Q2 3:00'))
    expect(bos()).toMatchObject({ statusLabel: 'Q2 3:00' })
    await h.offline()
    expect(bos()).toMatchObject({ statusLabel: null, lastKnownPeriod: 'Q2' })
    await act(async () => h.screen.unmount())
})

it('keeps final, scheduled, delayed, and postponed labels unchanged during an outage', async () => {
    const h = await mountLive(gamesPayload())
    await h.offline()
    const matchups = h.latest.liveSnapshot.teamMatchups
    for (const team of ['BOS', 'NYK']) expect(matchups.get(team)).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q1' })
    for (const team of ['LAL', 'GSW']) expect(matchups.get(team)).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q2' })
    for (const team of ['MIA', 'CHI']) expect(matchups.get(team)).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Half' })
    expect(matchups.get('DAL')).toMatchObject({ statusLabel: 'Final' })
    expect(matchups.get('HOU')).toMatchObject({ statusLabel: 'Final' })
    expect(matchups.get('PHX')?.statusLabel).toMatch(/7:00/)
    expect(matchups.get('SAC')?.statusLabel).toMatch(/7:00/)
    expect(matchups.get('CLE')).toMatchObject({ statusLabel: 'Delayed' })
    expect(matchups.get('DET')).toMatchObject({ statusLabel: 'Delayed' })
    expect(matchups.get('UTA')).toMatchObject({ statusLabel: 'Postponed' })
    expect(matchups.get('POR')).toMatchObject({ statusLabel: 'Postponed' })
    for (const team of ['DAL', 'HOU', 'PHX', 'SAC', 'CLE', 'DET', 'UTA', 'POR']) {
        expect(matchups.get(team)?.clockUnavailable).not.toBe(true)
        expect(matchups.get(team)?.lastKnownPeriod).toBeUndefined()
    }
    await act(async () => h.screen.unmount())
})

it('clears verified periods when the selected date changes', async () => {
    const payloadFor = (date: string) => ({ ...gamesPayload({ selectedDate: date }), todaysGames: [gameRow(date === '2026-10-27' ? 'Q1 8:42' : 'Q2 3:00')] })
    boundary.read.mockImplementation(async scope => payloadFor(String(scope.params.date)))
    let latest: ReturnType<typeof useMatchupData> | null = null
    const Probe = () => { latest = useMatchupData({ id: 'member' }, { id: 'account' }, { id: 'league' }, true, null, undefined, undefined, '2026-10-27'); return null }
    let screen!: ReturnType<typeof create>
    await act(async () => { screen = create(React.createElement(Probe)) })
    const bos = () => latest!.liveSnapshot.teamMatchups.get('BOS')
    expect(bos()).toMatchObject({ statusLabel: 'Q1 8:42' })
    await act(async () => { latest!.setSelectedDate('2026-10-28') })
    await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)) })
    expect(bos()).toMatchObject({ statusLabel: 'Q2 3:00' })
    await act(async () => { latest!.setSelectedDate('2026-10-27') })
    await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)) })
    expect(bos()).toMatchObject({ statusLabel: 'Q1 8:42' })
    boundary.online = false
    await act(async () => { window.dispatchEvent(new Event('offline')) })
    expect(bos()).toMatchObject({ statusLabel: null, lastKnownPeriod: 'Q1' })
    await act(async () => { latest!.setSelectedDate('2026-10-28') })
    await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)) })
    expect(bos()).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    await act(async () => screen.unmount())
})

it('clears verified periods when the league changes', async () => {
    const forLeague = (leagueId: string) => gamesPayload({ todaysGames: [gameRow(leagueId === 'league' ? 'Q1 8:42' : 'Q2 3:00')] })
    boundary.read.mockImplementation(async scope => forLeague(scope.leagueId ?? 'league'))
    const h = await mountLive(forLeague('league'))
    const bos = () => h.latest.liveSnapshot.teamMatchups.get('BOS')
    expect(bos()).toMatchObject({ statusLabel: 'Q1 8:42' })
    await h.setLeague('other', forLeague('other'))
    expect(bos()).toMatchObject({ statusLabel: 'Q2 3:00' })
    await h.setLeague('league', forLeague('league'))
    expect(bos()).toMatchObject({ statusLabel: 'Q1 8:42' })
    await h.offline()
    expect(bos()).toMatchObject({ statusLabel: null, lastKnownPeriod: 'Q1' })
    await h.setLeague('other', forLeague('other'))
    expect(bos()).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    await act(async () => h.screen.unmount())
})

const liveDate = '2026-10-31'
const liveRow = (id: string, nbaGameId: string, home: string, away: string, status: string, statusText: string | null) =>
    ({ id, nba_game_id: nbaGameId, home_team: home, away_team: away, status, game_status_text: statusText, game_date: liveDate })
const liveGame = (id: string, home: string, away: string, statusText: string | null,
    players: LiveSnapshot['games'][number]['home']['players'] = [], updatedAt = Date.now()): LiveSnapshot['games'][number] => ({
    id, nbaId: id, espnId: null, source: 'nba', status: 'InProgress', updatedAt,
    statusText: statusText ?? undefined, clock: undefined, period: undefined,
    home: { team: home, score: 20, players }, away: { team: away, score: 10, players: [] },
})
const liveSnapshot = (games: LiveSnapshot['games']): LiveSnapshot => ({ version: 1, mode: 'public', date: liveDate, capturedAt: Date.now(), games })
const livePayload = (todaysGames: unknown[], extra: Record<string, unknown> = {}) => ({
    context: { version: '1', league: { timezone: 'America/New_York' } },
    selectedDate: liveDate,
    matchup: { id: 'matchup', myMemberId: 'home', opponentMemberId: 'away', myPoints: 100, opponentPoints: 80 },
    myLineup: { starters: [], bench: [], ir: [], taxi: [] },
    oppLineup: { starters: [], bench: [], ir: [], taxi: [] },
    todaysGames, teamMatchups: {}, liveStats: {}, startedTeams: [],
    liveBasis: [{ id: 'matchup', homeMemberId: 'home', awayMemberId: 'away', homePoints: 100, awayPoints: 80, finalized: false, ready: true,
        players: [
            { playerId: 'ten', memberId: 'home', nbaId: '10', espnId: null, team: 'BOS', gameId: '0021', savedPoints: 10, savedAt: Date.now() - 30000, starter: true },
            { playerId: 'eleven', memberId: 'home', nbaId: '11', espnId: null, team: 'LAL', gameId: '0022', savedPoints: 12, savedAt: Date.now() - 30000, starter: true },
        ] }],
    ...extra,
})

it('keeps both clocks when one simultaneous starter box line is missing', async () => {
    liveSource.snapshot = liveSnapshot([
        liveGame('0021', 'BOS', 'NYK', 'Q2 4:15'),
        liveGame('0022', 'LAL', 'GSW', 'Q3 8:30', [['11', 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 25, 0]]),
    ])
    const h = await mountLive(livePayload([
        liveRow('a', '0021', 'BOS', 'NYK', 'InProgress', ''),
        liveRow('b', '0022', 'LAL', 'GSW', 'InProgress', ''),
    ]))
    const matchups = h.latest.liveSnapshot.teamMatchups
    expect(h.latest.liveDelayed).toBe(true)
    expect(h.latest.matchup?.myPoints).toBe(100)
    expect(matchups.get('BOS')).toMatchObject({ statusLabel: 'Q2 4:15' })
    expect(matchups.get('NYK')).toMatchObject({ statusLabel: 'Q2 4:15' })
    expect(matchups.get('LAL')).toMatchObject({ statusLabel: 'Q3 8:30' })
    expect(matchups.get('GSW')).toMatchObject({ statusLabel: 'Q3 8:30' })
    await act(async () => h.screen.unmount())
})

it('retains a verified quarter through periodless partials and a feed outage', async () => {
    const payload = (statusText: string | null) => livePayload([liveRow('a', '0021', 'BOS', 'NYK', 'InProgress', statusText)])
    liveSource.snapshot = liveSnapshot([liveGame('0021', 'BOS', 'NYK', 'Q2 5:00')])
    const h = await mountLive(payload('Q2 5:00'))
    const bos = () => h.latest.liveSnapshot.teamMatchups.get('BOS')
    expect(bos()).toMatchObject({ statusLabel: 'Q2 5:00' })

    liveSource.snapshot = liveSnapshot([liveGame('0021', 'BOS', 'NYK', '')])
    await h.refreshWith(payload(''))
    expect(bos()).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q2' })

    liveSource.snapshot = liveSnapshot([liveGame('0021', 'BOS', 'NYK', '4:12')])
    await h.refreshWith(payload('4:12'))
    expect(bos()).toMatchObject({ statusLabel: '4:12' })
    expect(bos()?.clockUnavailable).not.toBe(true)

    liveSource.snapshot = null
    await h.refreshWith(payload('4:12'))
    expect(bos()).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q2' })

    liveSource.snapshot = liveSnapshot([liveGame('0021', 'BOS', 'NYK', 'Q3 9:00')])
    await h.refreshWith(payload('Q3 9:00'))
    expect(bos()).toMatchObject({ statusLabel: 'Q3 9:00' })
    liveSource.snapshot = null
    await h.refreshWith(payload('Q3 9:00'))
    expect(bos()).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q3' })
    await act(async () => h.screen.unmount())
})

it('clears a verified quarter on final and isolates a different game id', async () => {
    liveSource.snapshot = liveSnapshot([liveGame('0021', 'BOS', 'NYK', 'Q2 5:00')])
    const h = await mountLive(livePayload([liveRow('a', '0021', 'BOS', 'NYK', 'InProgress', 'Q2 5:00')]))
    const bos = () => h.latest.liveSnapshot.teamMatchups.get('BOS')
    expect(bos()).toMatchObject({ statusLabel: 'Q2 5:00' })

    await h.refreshWith(livePayload([liveRow('a', '0021', 'BOS', 'NYK', 'Final', 'Final')]))
    expect(bos()).toMatchObject({ statusLabel: 'Final' })
    liveSource.snapshot = liveSnapshot([liveGame('0021', 'BOS', 'NYK', '')])
    await h.refreshWith(livePayload([liveRow('a', '0021', 'BOS', 'NYK', 'InProgress', '')]))
    expect(bos()).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })

    liveSource.snapshot = liveSnapshot([liveGame('0021', 'BOS', 'NYK', 'Q2 5:00')])
    await h.refreshWith(livePayload([liveRow('a', '0021', 'BOS', 'NYK', 'InProgress', 'Q2 5:00')]))
    liveSource.snapshot = liveSnapshot([liveGame('0021', 'BOS', 'NYK', '')])
    await h.refreshWith(livePayload([liveRow('b', '0021', 'BOS', 'NYK', 'InProgress', '')]))
    expect(bos()).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    await act(async () => h.screen.unmount())
})

it('never exposes a stale saved schedule clock without verified live evidence', async () => {
    liveSource.snapshot = liveSnapshot([liveGame('0022', 'LAL', 'GSW', 'Q2 5:15')])
    const h = await mountLive(livePayload([
        liveRow('a', '0021', 'BOS', 'NYK', 'InProgress', 'Q1 8:42'),
        liveRow('b', '0022', 'LAL', 'GSW', 'InProgress', 'Q1 8:42'),
    ]))
    const team = (name: string) => h.latest.liveSnapshot.teamMatchups.get(name)
    expect(team('BOS')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    expect(team('NYK')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    expect(team('LAL')).toMatchObject({ statusLabel: 'Q2 5:15' })
    await h.offline()
    expect(team('LAL')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q2' })
    expect(team('BOS')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    await act(async () => h.screen.unmount())
})

it('treats a scheduled live shape as unverified while saved says in progress', async () => {
    liveSource.snapshot = liveSnapshot([{ ...liveGame('0021', 'BOS', 'NYK', 'Q1 8:42'), status: 'Scheduled' }])
    const h = await mountLive(livePayload([
        liveRow('a', '0021', 'BOS', 'NYK', 'InProgress', 'Q1 8:42'),
        liveRow('b', '0022', 'LAL', 'GSW', 'InProgress', 'Q2 5:15'),
    ]))
    expect(h.latest.liveSnapshot.teamMatchups.get('BOS')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    await act(async () => h.screen.unmount())
})

it('never seeds verified periods from a stale saved context without live evidence', async () => {
    const stale = livePayload([liveRow('a', '0021', 'BOS', 'NYK', 'InProgress', 'Q2 5:00')],
        { context: { version: '1', league: { timezone: 'America/New_York' }, stale: true } })
    const h = await mountLive(stale)
    const bos = () => h.latest.liveSnapshot.teamMatchups.get('BOS')
    expect(bos()).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    liveSource.snapshot = liveSnapshot([liveGame('0021', 'BOS', 'NYK', 'Q2 5:00')])
    await h.refreshWith(livePayload([liveRow('a', '0021', 'BOS', 'NYK', 'InProgress', 'Q2 5:00')]))
    expect(bos()).toMatchObject({ statusLabel: 'Q2 5:00' })
    await h.offline()
    expect(bos()).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q2' })
    await act(async () => h.screen.unmount())
})

it('keeps verified public live clocks when the saved context is stale', async () => {
    liveSource.snapshot = liveSnapshot([liveGame('0021', 'BOS', 'NYK', 'Q3 8:30')])
    const h = await mountLive(livePayload([
        liveRow('a', '0021', 'BOS', 'NYK', 'InProgress', ''),
        liveRow('b', '0022', 'LAL', 'GSW', 'InProgress', 'Q1 8:42'),
    ], { context: { version: '1', league: { timezone: 'America/New_York' }, stale: true } }))
    const team = (name: string) => h.latest.liveSnapshot.teamMatchups.get(name)
    expect(team('BOS')).toMatchObject({ statusLabel: 'Q3 8:30' })
    expect(team('NYK')).toMatchObject({ statusLabel: 'Q3 8:30' })
    expect(team('BOS')?.clockUnavailable).not.toBe(true)
    expect(team('NYK')?.clockUnavailable).not.toBe(true)
    expect(team('LAL')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    expect(team('GSW')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    await h.offline()
    expect(team('BOS')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q3' })
    expect(team('NYK')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q3' })
    expect(team('LAL')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    expect(team('GSW')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: null })
    await act(async () => h.screen.unmount())
})

it('drops a clock that stopped appearing in fresh polls while a sibling stays verified', async () => {
    const observedAt = Date.now()
    const gameA = { ...liveGame('0021', 'BOS', 'NYK', 'Q2 4:15', [], observedAt), observedAt }
    const gameB = liveGame('0022', 'LAL', 'GSW', 'Q3 8:30', [['11', 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 25, 0]], observedAt)
    liveSource.snapshot = liveSnapshot([gameA, gameB])
    const payload = livePayload([
        liveRow('a', '0021', 'BOS', 'NYK', 'InProgress', ''),
        liveRow('b', '0022', 'LAL', 'GSW', 'InProgress', ''),
    ])
    const h = await mountLive(payload)
    const team = (name: string) => h.latest.liveSnapshot.teamMatchups.get(name)
    expect(team('BOS')).toMatchObject({ statusLabel: 'Q2 4:15' })
    expect(team('LAL')).toMatchObject({ statusLabel: 'Q3 8:30' })

    liveSource.snapshot = liveSnapshot([{ ...gameA, observedAt: observedAt - 130000 }, gameB])
    await h.refreshWith(payload)
    expect(team('BOS')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q2' })
    expect(team('NYK')).toMatchObject({ statusLabel: null, clockUnavailable: true, lastKnownPeriod: 'Q2' })
    expect(team('LAL')).toMatchObject({ statusLabel: 'Q3 8:30' })
    expect(team('LAL')?.clockUnavailable).not.toBe(true)
    expect(h.latest.matchup?.myPoints).toBe(100)
    expect(h.latest.liveSnapshot.todaysGames.find(game => game.nba_game_id === '0021')?.home_score).toBe(20)

    liveSource.snapshot = liveSnapshot([{ ...gameA, observedAt: Date.now() }, gameB])
    await h.refreshWith(payload)
    expect(team('BOS')).toMatchObject({ statusLabel: 'Q2 4:15' })
    await act(async () => h.screen.unmount())
})
