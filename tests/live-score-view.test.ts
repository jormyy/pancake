import { describe, expect, it } from 'vitest'
import { liveScoreView } from '../lib/live-score-view'
import type { LiveSnapshot, SavedLiveMatchup } from '@pancake/core'

const now = Date.parse('2026-10-31T23:00:00Z')
const basis = (): SavedLiveMatchup => ({ id: 'other', homeMemberId: 'a', awayMemberId: 'b', homePoints: 100,
    awayPoints: 80, ready: true, finalized: false, players: [{ playerId: 'player', memberId: 'a', nbaId: '10', espnId: '20',
        team: 'BOS', gameId: '0021', savedPoints: 10, savedAt: now - 30000, starter: true }] })
const snapshot = (): LiveSnapshot => ({ version: 1, mode: 'public', date: '2026-10-31', capturedAt: now,
    games: [{ id: '0021', nbaId: '0021', espnId: null, source: 'nba', status: 'InProgress', updatedAt: now,
        home: { team: 'BOS', score: 14, players: [['10',14,0,0,0,0,0,0,0,0,0,0,0,25,0]] },
        away: { team: 'NYK', score: 9, players: [] } }] })
function home(line = basis()) {
    return { selectedDate: '2026-10-31', matchup: { id: 'other', myMemberId: 'a', opponentMemberId: 'b', myPoints: line.homePoints, opponentPoints: line.awayPoints },
        liveBasis: [line], leagueMatchups: [{ id: 'other', homePoints: line.homePoints, awayPoints: line.awayPoints }],
        todaysGames: [{ id: 'g', nba_game_id: '0021', home_team: 'BOS', away_team: 'NYK', status: 'InProgress' }],
        liveStats: {},
    } as unknown as Parameters<typeof liveScoreView>[0]
}

describe('home and other-team live scores', () => {
    it('keeps future scheduled players saved while live teammates keep updating', () => {
        const saved = home()
        saved.liveBasis![0].players.push({ ...saved.liveBasis![0].players[0], playerId: 'later', nbaId: '11', gameId: '0022', team: 'LAL' })
        saved.todaysGames.push({ ...saved.todaysGames[0], id: 'later-game', nba_game_id: '0022', home_team: 'LAL', away_team: 'GSW',
            status: 'Scheduled', game_time: new Date(now + 3600000).toISOString() })
        const view = liveScoreView(saved, snapshot(), { points: 1 }, now)
        expect(view.matchup?.myPoints).toBe(104)
        expect(view.delayed).toBe(false)
        saved.todaysGames[1].game_time = new Date(now - 1000).toISOString()
        expect(liveScoreView(saved, snapshot(), { points: 1 }, now)).toMatchObject({ delayed: false, matchup: { myPoints: 104 } })
    })

    it('combines unfinished prior-day and current-day scores without double counting', () => {
        const saved = home()
        saved.liveBasis![0].players.push({ ...saved.liveBasis![0].players[0], playerId: 'other-date', nbaId: '11', gameId: '0022' })
        const older = snapshot()
        older.date = '2026-10-30'
        const current = snapshot()
        current.games[0] = { ...current.games[0], id: '0022', nbaId: '0022', home: { ...current.games[0].home,
            players: [['11', 14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 25, 0]] } }
        const view = liveScoreView(saved, [older, current], { points: 1 }, now)
        expect(view.matchup?.myPoints).toBe(108)
        expect(view.delayed).toBe(false)
    })

    it('uses the same formula for the displayed matchup, other-matchup list, and player line', () => {
        const view = liveScoreView(home(), snapshot(), { points: 1 }, now)
        expect(view.matchup?.myPoints).toBe(104)
        expect(view.leagueMatchups[0].homePoints).toBe(104)
        expect(view.liveStats.player.points).toBe(14)
    })

    it('shows saved scores for stale data, an outage, or the server off switch', () => {
        for (const source of [null, { ...snapshot(), capturedAt: now - 120001 }, { ...snapshot(), mode: 'database' as const, games: [] }]) {
            const view = liveScoreView(home(), source, { points: 1 }, now)
            expect(view.matchup?.myPoints).toBe(100)
            expect(view.delayed).toBe(source?.mode !== 'database')
        }
    })

    it('does not count a delayed final save twice and preserves subsequent official corrections', () => {
        const line = basis(), source = snapshot()
        source.games[0].status = 'Final'
        line.ready = false
        expect(liveScoreView(home(line), source, { points: 1 }, now).matchup?.myPoints).toBe(100)
        line.ready = true
        line.homePoints = 104
        line.players[0].savedPoints = 14
        line.players[0].final = true
        expect(liveScoreView(home(line), source, { points: 1 }, now).matchup?.myPoints).toBe(104)
        line.homePoints = 105
        line.players[0].savedPoints = 15
        expect(liveScoreView(home(line), source, { points: 1 }, now).matchup?.myPoints).toBe(105)
    })

    it('past-day and finalized views remain official when the live route is unavailable', () => {
        const saved = home()
        saved.selectedDate = '2026-10-30'
        saved.liveBasis = []
        expect(liveScoreView(saved, null, { points: 1 }, now).matchup?.myPoints).toBe(100)
        const line = basis()
        line.finalized = true
        expect(liveScoreView(home(line), snapshot(), { points: 100 }, now).matchup?.myPoints).toBe(100)
    })

    it('formats the provider clock for overtime', () => {
        const source = snapshot()
        source.games[0].period = 5
        source.games[0].clock = 'PT03M09.90S'
        expect(liveScoreView(home(), source, { points: 1 }, now).todaysGames[0].game_status_text).toBe('OT 3:09')
    })

    it('keeps halftime and quarter clocks from the feed instead of a zero countdown', () => {
        const half = snapshot()
        half.games[0].period = 2
        half.games[0].clock = 'PT00M00.00S'
        half.games[0].statusText = 'Halftime'
        expect(liveScoreView(home(), half, { points: 1 }, now).todaysGames[0].game_status_text).toBe('Half')
        const quarter = snapshot()
        quarter.games[0].period = 1
        quarter.games[0].clock = 'PT08M42.00S'
        quarter.games[0].statusText = 'Q1 8:42'
        expect(liveScoreView(home(), quarter, { points: 1 }, now).todaysGames[0].game_status_text).toBe('Q1 8:42')
    })

    it('leaves a scheduled game on its tip time while its feed is empty', () => {
        const source = snapshot()
        source.games[0] = { ...source.games[0], status: 'Scheduled', clock: undefined, period: undefined }
        const saved = home()
        saved.todaysGames[0] = { ...saved.todaysGames[0], status: 'Scheduled', game_status_text: '7:00 pm ET' }
        expect(liveScoreView(saved, source, { points: 1 }, now).todaysGames[0].game_status_text).toBe('7:00 pm ET')
    })

    it('preserves a verified period from a partial in-progress feed', () => {
        const source = snapshot()
        source.games[0] = { ...source.games[0], status: 'InProgress', period: 2, clock: undefined, statusText: undefined }
        expect(liveScoreView(home(), source, { points: 1 }, now).todaysGames[0].game_status_text).toBe('Q2')
    })

    it('clears stale status text when an in-progress feed has no period or clock', () => {
        const saved = home()
        saved.todaysGames[0] = { ...saved.todaysGames[0], game_status_text: 'Q3 4:00' }
        const source = snapshot()
        source.games[0] = { ...source.games[0], status: 'InProgress', period: undefined, clock: undefined, statusText: undefined }
        expect(liveScoreView(saved, source, { points: 1 }, now).todaysGames[0].game_status_text).toBeNull()
    })

    it('accepts a partial saved screen before its game data arrives', () => {
        const partial = { ...home(), todaysGames: undefined, leagueMatchups: undefined } as unknown as ReturnType<typeof home>
        expect(liveScoreView(partial, null, {}, now).todaysGames).toEqual([])
    })
})


it('keeps each lineup date when the player rests on the selected day', () => {
    const saved = home()
    const prior = { ...saved.liveBasis![0].players[0], gameDate: '2026-10-30' }
    saved.liveBasis![0].players = [prior, { ...prior, gameDate: '2026-10-31', gameId: null, savedPoints: 0 }]
    const older = snapshot()
    older.date = '2026-10-30'
    const view = liveScoreView(saved, [older, { ...snapshot(), games: [] }], { points: 1 }, now)
    expect(view.matchup?.myPoints).toBe(104)
    expect(view.delayed).toBe(false)
    expect(view.liveStats).toEqual({})
})

it('counts a resolved game only once across exact and fallback identities', () => {
    const saved = home()
    const prior = { ...saved.liveBasis![0].players[0], gameDate: '2026-10-31' }
    saved.liveBasis![0].players = [prior, { ...prior, gameId: null, savedPoints: 0 }]
    const view = liveScoreView(saved, snapshot(), { points: 1 }, now)
    expect(view.matchup?.myPoints).toBe(104)
    expect(view.delayed).toBe(false)
})

it('preserves unavailable players while the rest of the matchup overlays', () => {
    for (const [status, game_status_text] of [['Scheduled', 'PPD - postponed'], ['Scheduled', 'Postponed'], ['Scheduled', 'Cancelled'], ['InProgress', 'Suspended']]) {
        const saved = home()
        saved.liveBasis![0].players.push({ ...saved.liveBasis![0].players[0], playerId: 'unavailable', nbaId: '11', gameId: '0022', team: 'LAL' })
        saved.liveGames = [...saved.todaysGames]
        saved.todaysGames.push({ ...saved.todaysGames[0], id: 'unavailable-game', nba_game_id: '0022', home_team: 'LAL', away_team: 'GSW', status, game_status_text })
        const live = snapshot()
        live.games.push({ ...live.games[0], id: '0022', nbaId: '0022', home: { team: 'LAL', score: 7, players: [['11', 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 12, 0]] },
            away: { team: 'GSW', score: 5, players: [] } })
        const view = liveScoreView(saved, live, { points: 1 }, now)
        expect(view.matchup?.myPoints).toBe(104)
        expect(view.delayed).toBe(false)
        expect(view.liveStats.unavailable).toBeUndefined()
    }
})

it('does not match a prior-day provider fallback to the selected game list', () => {
    const saved=home()
    saved.liveBasis=[]
    const older=snapshot()
    older.date='2026-10-30'
    older.games[0].nbaId=null
    older.games[0].espnId='4001'
    older.games[0].source='espn'
    expect(liveScoreView(saved,[older],{points:1},now).todaysGames).toEqual(saved.todaysGames)
})

it('keeps postponed and suspended status text out of overlay candidates', () => {
    for(const game_status_text of ['Postponed','PPD','Game suspended','Canceled']) {
        const saved=home()
        saved.liveBasis![0].players.push({...saved.liveBasis![0].players[0],playerId:'unavailable',nbaId:'11',gameId:'0022',team:'LAL'})
        saved.todaysGames.push({...saved.todaysGames[0],id:'unavailable-game',nba_game_id:'0022',home_team:'LAL',away_team:'GSW',status:'Scheduled',game_status_text})
        expect(liveScoreView(saved,snapshot(),{points:1},now).matchup?.myPoints).toBe(104)
    }
})

it('overlays both healthy clocks when one simultaneous starter box line is missing', () => {
    const saved = home()
    saved.liveBasis![0].players.push({ ...saved.liveBasis![0].players[0], playerId: 'second', nbaId: '11', gameId: '0022', team: 'LAL', savedPoints: 12 })
    saved.todaysGames.push({ ...saved.todaysGames[0], id: 'g2', nba_game_id: '0022', home_team: 'LAL', away_team: 'GSW', status: 'InProgress' })
    const source = snapshot()
    source.games = [
        { ...source.games[0], statusText: 'Q2 4:15', clock: 'PT04M15.00S', period: 2, home: { team: 'BOS', score: 14, players: [] } },
        { ...source.games[0], id: '0022', nbaId: '0022', statusText: 'Q3 8:30', clock: 'PT08M30.00S', period: 3,
            home: { team: 'LAL', score: 20, players: [['11',20,0,0,0,0,0,0,0,0,0,0,0,25,0]] }, away: { team: 'GSW', score: 10, players: [] } },
    ]
    const view = liveScoreView(saved, source, { points: 1 }, now)
    expect(view.matchup?.myPoints).toBe(100)
    expect(view.delayed).toBe(true)
    expect(view.clockMode).toBe('public')
    expect([...view.verifiedClocks].sort()).toEqual(['g', 'g2'])
    expect(view.todaysGames[0].game_status_text).toBe('Q2 4:15')
    expect(view.todaysGames[1].game_status_text).toBe('Q3 8:30')
})

it('verifies only games matched by a valid fresh public snapshot', () => {
    const saved = home()
    saved.todaysGames[0] = { ...saved.todaysGames[0], id: 'a', game_status_text: 'Q1 8:42' }
    saved.todaysGames.push({ ...saved.todaysGames[0], id: 'b', nba_game_id: '0022', home_team: 'LAL', away_team: 'GSW', game_status_text: 'Q1 8:42' })
    const source = snapshot()
    source.games = [{ ...source.games[0], id: '0022', nbaId: '0022', statusText: 'Q2 5:15', clock: 'PT05M15.00S', period: 2,
        home: { team: 'LAL', score: 20, players: [] }, away: { team: 'GSW', score: 10, players: [] } }]
    const view = liveScoreView(saved, source, { points: 1 }, now)
    expect([...view.verifiedClocks]).toEqual(['b'])
    expect(view.todaysGames[0].game_status_text).toBe('Q1 8:42')
    expect(view.todaysGames[1].game_status_text).toBe('Q2 5:15')

    source.games[0] = { ...source.games[0], status: 'Scheduled' }
    expect([...liveScoreView(saved, source, { points: 1 }, now).verifiedClocks]).toEqual([])

    source.games[0] = { ...source.games[0], status: 'InProgress', updatedAt: now + 5001 }
    expect([...liveScoreView(saved, source, { points: 1 }, now).verifiedClocks]).toEqual([])
})

it('expires a clock whose last observation aged out but keeps scores and stats', () => {
    const saved = home()
    saved.todaysGames[0] = { ...saved.todaysGames[0], game_status_text: 'Q2 4:15' }
    const source = snapshot()
    source.games[0].observedAt = now - 120001
    const view = liveScoreView(saved, source, { points: 1 }, now)
    expect(view.verifiedClocks.has('g')).toBe(false)
    expect(view.todaysGames[0]).toMatchObject({ home_score: 14, away_score: 9 })
    expect(view.matchup?.myPoints).toBe(104)
    expect(view.liveStats.player.points).toBe(14)
})

it('keeps a newer stored clock and score without blocking independent stat updates or a final', () => {
    const saved = home()
    const game = saved.todaysGames[0]
    const clockAt = now - 2000
    saved.todaysGames[0] = { ...game, game_status_text: 'Q4 0:07', home_score: 22, away_score: 13,
        liveFeed: { clockAt, statsAt: clockAt, source: 'nba', players: ['player'], onCourt: [] } }
    const player = saved.liveBasis![0].players[0]
    player.savedAt = clockAt
    player.savedPoints = 22
    saved.liveStats.player = { points: 22, rebounds: 0, assists: 0, steals: 0, blocks: 0, turnovers: 0,
        threeMade: 0, fgMade: 0, fgAttempted: 0, ftMade: 0, ftAttempted: 0, fouls: 0,
        doubleDouble: false, tripleDouble: false, minutesPlayed: 25, didNotPlay: false }
    const source = snapshot()
    const row = source.games[0]
    row.updatedAt = now - 40000
    row.period = 4
    row.clock = 'PT00M36S'
    row.home.score = row.home.players[0][1] = 20
    const view = () => liveScoreView(saved, source, { points: 1 }, now)
    const held = view()
    expect(held.verifiedClocks.has('g')).toBe(true)
    expect(held.liveStats.player.points).toBe(22)
    expect.soft(held.todaysGames[0]).toMatchObject({ game_status_text: 'Q4 0:07', home_score: 22, away_score: 13 })

    player.savedAt = now - 60000
    const corrected = view()
    expect(corrected.liveStats.player.points).toBe(20)
    expect.soft(corrected.todaysGames[0].game_status_text).toBe('Q4 0:07')
    row.status = 'Final'
    expect(view().todaysGames[0]).toMatchObject({ status: 'Final', home_score: 20 })
    row.status = 'InProgress'
    row.updatedAt = now
    row.observedAt = now - 3000
    expect.soft(view().todaysGames[0].game_status_text).toBe('Q4 0:07')
    row.observedAt = now
    row.clock = 'PT00M03S'
    expect(view().todaysGames[0]).toMatchObject({ game_status_text: 'Q4 0:03', home_score: 20 })
})

it('keeps freshly re-observed and final clocks verified', () => {
    const source = snapshot()
    source.games[0].observedAt = now - 5000
    expect(liveScoreView(home(), source, { points: 1 }, now).verifiedClocks.has('g')).toBe(true)
    source.games[0] = { ...source.games[0], status: 'Final', observedAt: now - 300000 }
    expect(liveScoreView(home(), source, { points: 1 }, now).verifiedClocks.has('g')).toBe(true)
})

it('falls back to the envelope capture time when a game has no observation time', () => {
    const source = snapshot()
    source.games[0].observedAt = undefined
    expect(liveScoreView(home(), source, { points: 1 }, now).verifiedClocks.has('g')).toBe(true)
})

it('clears on-court flags during End Q1 breaks on both public snapshots and saved liveFeed fallback', () => {
    const source = snapshot()
    source.games[0].statusText = 'End Q1'
    source.games[0].clock = undefined
    source.games[0].onCourt = ['10']
    expect(liveScoreView(home(), source, { points: 1 }, now).onCourt).toEqual([])

    const saved = home()
    saved.liveStats = { player: { points: 14, rebounds: 0, assists: 0, steals: 0, blocks: 0, turnovers: 0, threeMade: 0, fgMade: 0, fgAttempted: 0, ftMade: 0, ftAttempted: 0, fouls: 0, doubleDouble: false, tripleDouble: false, minutesPlayed: 12, didNotPlay: false } }
    saved.todaysGames[0] = {
        ...saved.todaysGames[0],
        game_status_text: 'End Q1',
        liveFeed: { statsAt: now, clockAt: now, source: 'nba', players: ['player'], onCourt: ['player'] },
    }
    expect(liveScoreView(saved, null, { points: 1 }, now).onCourt).toEqual([])
})
