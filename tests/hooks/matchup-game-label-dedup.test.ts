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

    boundary.online = true
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusText).toBe('Q1 8:42')
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusLabel).toBe('Q1 8:42')

    boundary.online = false
    await act(async () => { window.dispatchEvent(new Event('offline')) })
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusText).toBe('Q1 8:42')
    expect(latest!.liveSnapshot.teamMatchups.get('BOS')?.statusLabel).toBeNull()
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
