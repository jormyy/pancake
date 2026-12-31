import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import type { LiveSnapshot, SavedLivePlayer } from '@pancake/core'
import { createLiveHandler } from '../server/live/handler'
import { liveScoreView } from '@/lib/live-score-view'
import { keepNewestGames } from '@/hooks/use-public-live-snapshot'
import { gameClockLabel } from '@/lib/game-clock'
import { lineupStatColumns, scoreBreakdown } from '@/lib/score-breakdown'
import { gameElapsedSeconds } from '../supabase/functions/_shared/gameProgress'

// Live-data audit: replay the same CLE at ATL possession through the public route and the Home checkpoint.
const capture = (file: string) => JSON.parse(readFileSync(`tests/fixtures/live-espn/2026-10-30T01-00-${file}.json`, 'utf8')).payload
const date = '2026-10-29'
const now = Date.parse('2026-10-30T01:00:50.105Z')
const nba = capture('50.022Z-nba-boxscore-0022600144')
const event = capture('49.445Z-scoreboard').events.find((row: { id: string }) => row.id === '401909893')
const summary = capture('49.554Z-summary-401909893')
const player: SavedLivePlayer = { playerId: 'daniels', memberId: 'home', nbaId: '1630700', espnId: '4869342', team: 'ATL',
    gameId: nba.game.gameId, gameDate: date, savedAt: 0, savedPoints: 0, starter: true }

async function replay(box?: typeof nba, board = nba.game, espn = { event, summary }): Promise<LiveSnapshot> {
    vi.stubGlobal('fetch', async (input: string) => {
        const url = new URL(input)
        if (url.hostname === 'site.api.espn.com') return Response.json(url.pathname.endsWith('scoreboard') ? { events: [espn.event] } : espn.summary)
        if (url.hostname !== 'cdn.nba.com' || !box) return new Response(null, { status: 403 })
        return Response.json(url.pathname.includes('scoreboard') ? { scoreboard: { games: [board] } } : box)
    })
    const response = await createLiveHandler({ now: () => now })(new Request(`http://localhost/api/live/${date}`))
    expect(response.status).toBe(200)
    return response.json()
}

afterEach(() => vi.unstubAllGlobals())

function view(snapshot: LiveSnapshot, players = [player], statusText = '') {
    const saved = { selectedDate: date, liveStats: {}, matchup: { id: 'week', myMemberId: 'home', opponentMemberId: 'away' },
        liveBasis: [{ id: 'week', homeMemberId: 'home', awayMemberId: 'away', homePoints: 0, awayPoints: 0, finalized: false, players }],
        todaysGames: [{ id: 'atl', nba_game_id: nba.game.gameId, home_team: 'ATL', away_team: 'CLE', game_date: date,
            status: 'InProgress', game_status_text: statusText }] } as unknown as Parameters<typeof liveScoreView>[0]
    return liveScoreView(saved, snapshot, { points: 1 }, now)
}

it('keeps a verified player line and its source when a teammate has no identity link, without publishing partial totals', async () => {
    const result = view(await replay(), [player, { ...player, playerId: 'unlinked', espnId: null, nbaId: null }])
    expect(result.liveStats.daniels).toMatchObject({ points: 2, rebounds: 1, steals: 1, minutesPlayed: 13, source: 'espn' })
    expect(result.onCourt).toEqual(['daniels'])
    expect(result.liveStats.unlinked).toBeUndefined()
    expect(result).toMatchObject({ delayed: true, matchup: { myPoints: 0 } })
})

it('uses the later matching ESPN scoreboard clock without retiming the player statistics', async () => {
    const snapshot = await replay()
    expect(snapshot.games[0]).toMatchObject({ source: 'espn', period: 2, clock: 'PT2M18S', updatedAt: Date.parse(summary.meta.lastUpdatedAt) })
    expect(view(snapshot).todaysGames[0].game_status_text).toBe('Q2 2:18')
})

for (const state of ['in', 'post']) {
    it(state === 'in' ? 'drops ESPN active flags at zero before the final is confirmed' : 'keeps the game when a final ESPN summary omits period and clock', async () => {
        const feed = structuredClone({ event, summary })
        const type = { state, completed: state === 'post', detail: state === 'post' ? 'Final' : '0.0 - 4th' }
        const status = { period: 4, displayClock: '0.0', type }
        feed.event.status = feed.event.competitions[0].status = status
        feed.summary.header.competitions[0].status = state === 'post' ? { type } : status

        const [game] = (await replay(undefined, undefined, feed)).games
        expect(game).toMatchObject({ source: 'espn', status: 'InProgress', period: 4, clock: 'PT0M00.0S' })
        expect(Boolean(game.completionPending)).toBe(state === 'post')
        expect(game.onCourt ?? []).toEqual([])
    })
}

it('uses an NBA text clock rather than dropping the complete newer box when its clock field is blank', async () => {
    const box = structuredClone(nba)
    box.game.gameClock = ''
    const snapshot = await replay(box)
    expect(snapshot.games[0]).toMatchObject({ source: 'nba', statusText: 'Q2 2:17', clock: 'PT2M17S' })
    expect(gameElapsedSeconds(box.game)).toBe(1303)
    expect(view(snapshot).liveStats.daniels.minutesPlayed).toBe(14.32)
})

it('keeps fresh structured time ahead of stale text and distinguishes final-stat reconciliation from a running clock', () => {
    expect(gameClockLabel({ status: 'InProgress', statusText: 'Q2 2:31', period: 2, clock: nba.game.gameClock })).toBe('Q2 2:17')
    expect(gameClockLabel({ status: 'InProgress', statusText: 'Awaiting final stats' })).toBe('Final pending')
})

it('never shows a prior date, expired observation or paused game as currently on court', async () => {
    const snapshot = await replay(nba)
    expect(view(snapshot).onCourt).toEqual(['daniels'])
    expect(view(snapshot, [{ ...player, gameDate: '2026-10-28' }]).onCourt).toEqual([])
    expect(view(snapshot, [player], 'Suspended').todaysGames[0].game_status_text).toBe('Suspended')
    expect(view(snapshot, [player], 'Suspended').onCourt).toEqual([])
    snapshot.games[0].observedAt = now - 120001
    expect(view(snapshot).onCourt).toEqual([])
    expect(view(snapshot).delayed).toBe(true)
    snapshot.games[0].observedAt = now
    snapshot.games[0].completionPending = true
    expect(view(snapshot).onCourt).toEqual([])
    expect(view(snapshot).todaysGames[0].game_status_text).toBe('Final pending')
})

it('accepts a verified NBA final even when an ESPN completion hint has a later timestamp', async () => {
    const pending = await replay()
    pending.games[0].completionPending = true
    pending.games[0].updatedAt = now
    const official = await replay(nba)
    official.games[0].status = 'Final'
    expect(keepNewestGames(pending, official)?.games[0]).toMatchObject({ source: 'nba', status: 'Final' })
})

it('does not display unknown turnovers as a reported zero in either stat view', async () => {
    const stats = view(await replay()).liveStats.daniels
    const settings = { turnovers: -1 }
    const column = lineupStatColumns(settings)[0]
    expect(column.value(stats)).toBe('0')
    const missing = { ...stats, turnovers: null }
    expect(column.value(missing)).toBe('–')
    expect(scoreBreakdown(missing, settings)[0]).toMatchObject({ count: null, points: null })
})

it('restores the recorded player source, court and clock from the saved Home checkpoint during an outage', async () => {
    const line = view(await replay(nba)).liveStats.daniels
    const saved = { selectedDate: date, liveStats: { daniels: { ...line, source: undefined, onCourt: undefined } },
        todaysGames: [{ id: 'atl', nba_game_id: player.gameId, home_team: 'ATL', away_team: 'CLE', game_date: date,
            status: 'InProgress', game_status_text: nba.game.gameStatusText,
            liveFeed: { statsAt: now, clockAt: now, source: 'nba', players: ['daniels'], onCourt: ['daniels'] } }] } as unknown as Parameters<typeof liveScoreView>[0]
    const fresh = liveScoreView(saved, null, {}, now)
    expect(fresh.liveStats.daniels).toMatchObject({ source: 'nba', onCourt: true })
    expect(fresh.verifiedClocks.has('atl')).toBe(true)
    const expired = liveScoreView(saved, null, {}, now + 120001)
    expect(expired.onCourt).toEqual([])
    expect(expired.verifiedClocks.has('atl')).toBe(false)
})

it('does not let a late cache response move the scoreboard backwards at the same stat revision', async () => {
    const fresh = await replay()
    const late = structuredClone(fresh)
    late.capturedAt -= 1000
    late.games[0].clock = 'PT2M31S'
    expect(keepNewestGames(fresh, late)?.games[0].clock).toBe('PT2M18S')
})

it('keeps a complete NBA line when only its matching scoreboard supplies the clock', async () => {
    const box = structuredClone(nba)
    box.game.gameClock = ''
    box.game.gameStatusText = 'Q2'
    const snapshot = await replay(box)
    expect(snapshot.games[0]).toMatchObject({ source: 'nba', clock: 'PT02M17.00S' })
    expect(view(snapshot).liveStats.daniels.minutesPlayed).toBe(14.32)
})

it('recovers the same possession when the matching NBA board has a text clock only', async () => {
    const box = structuredClone(nba)
    box.game.gameClock = ''
    box.game.gameStatusText = 'Q2'
    const snapshot = await replay(box, { ...nba.game, gameClock: '' })
    expect(snapshot.games[0]).toMatchObject({ source: 'nba', clock: 'PT2M17S' })
})

it('does not publish contradictory on-court flags for an explicit DNP', async () => {
    const box = structuredClone(nba)
    const reserve = box.game.homeTeam.players.find((row: { personId: number }) => row.personId === 1643544)
    reserve.oncourt = '1'
    const snapshot = await replay(box)
    expect(snapshot.games[0].onCourt).not.toContain('1643544')
    expect(snapshot.games[0].onCourt).toContain('1630700')
})

it('distinguishes a suspension or cancellation from a postponed tipoff', () => {
    expect(gameClockLabel({ status: 'InProgress', statusText: 'Game suspended' })).toBe('Suspended')
    expect(gameClockLabel({ status: 'Scheduled', statusText: 'Canceled' })).toBe('Canceled')
})
