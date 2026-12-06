import { boundary } from '../helpers/screen-view-boundary'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { useMatchupData } from '@/hooks/use-matchup-data'
const clock = vi.hoisted(() => ({ calls: [] as { status?: string | null; statusText?: string | null }[] }))
vi.mock('@/lib/game-clock', async importOriginal => {
    const actual = await importOriginal<typeof import('@/lib/game-clock')>()
    return { ...actual, gameClockLabel: (input: Parameters<typeof actual.gameClockLabel>[0]) => { clock.calls.push(input); return actual.gameClockLabel(input) } }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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
