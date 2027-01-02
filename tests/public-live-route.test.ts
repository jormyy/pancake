import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { keepNewestGames, type LiveSnapshot } from '@pancake/core'
import { liveScoreView } from '../lib/live-score-view'
import { createLiveHandler } from '../server/live/handler'

const now = Date.parse('2026-10-31T23:00:05Z')
const date = '2026-10-31'
const stats = { points: 5, reboundsTotal: 1, reboundsOffensive: 0, reboundsDefensive: 1, assists: 1, steals: 0, blocks: 0,
  turnovers: 0, threePointersMade: 1, threePointersAttempted: 2, fieldGoalsMade: 2, fieldGoalsAttempted: 4,
  freeThrowsMade: 0, freeThrowsAttempted: 0, foulsPersonal: 0, plusMinusPoints: 0, minutes: 'PT5M00S' }
const box = { gameId: '0022600001', gameEt: '2026-10-31T19:00:00-04:00', gameStatus: 2, gameStatusText: 'Q1', period: 1, gameClock: 'PT07M00S',
  homeTeam: { teamTricode: 'BOS', score: 5, players: [{ personId: 10, name: 'Public player', played: 1, statistics: stats }] },
  awayTeam: { teamTricode: 'NYK', score: 5, players: [{ personId: 11, name: 'Public player', played: 1, statistics: stats }] } }
const event = { id:'4001',date:'2026-10-31T23:00:00Z',season:{type:2,year:2027},
  status:{period:1,displayClock:'7:00',type:{state:'in'}},competitions:[{date:'2026-10-31T23:00:00Z',
    status:{period:1,displayClock:'7:00',type:{state:'in'}},competitors:[
      {homeAway:'home',score:'5',team:{abbreviation:'BOS'}},{homeAway:'away',score:'5',team:{abbreviation:'NY'}}]}] }

function summary(source = event) {
  return {header:{id:source.id,season:source.season,competitions:[{...source.competitions[0],status:source.status}]},
    meta:{lastUpdatedAt:new Date(now).toISOString()},boxscore:{players:['BOS','NY'].map((team,index)=>({team:{abbreviation:team},statistics:[{
      names:['PTS','REB','AST','STL','BLK','TO','PF','OREB','DREB','+/-','FG','3PT','FT','MIN'],athletes:[{
        athlete:{id:String(20+index),displayName:'Player'},didNotPlay:false,stats:[source.competitions[0].competitors[index].score,'1','1','0','0','0','0','0','1','0','2-4','1-2','0-0','5:00'],
      }]}]}))} }
}

function liveBox(id: string, home: string, away: string, options: { gameStatus?: number; period?: number; clock?: string; statusText?: string } = {}) {
  const { gameStatus = 2, period = 1, clock = 'PT07M00S', statusText = 'Q1' } = options
  const seed = Number(id.slice(-3)) * 4
  return { gameId: id, gameEt: '2026-10-31T19:00:00-04:00', gameStatus, gameStatusText: statusText, period, gameClock: clock,
    homeTeam: { teamTricode: home, score: 5, players: [{ personId: seed + 1, name: 'Public player', played: 1, statistics: stats }] },
    awayTeam: { teamTricode: away, score: 5, players: [{ personId: seed + 2, name: 'Public player', played: 1, statistics: stats }] } }
}

function boardRow(game: ReturnType<typeof liveBox>) {
  return { gameId: game.gameId, gameEt: game.gameEt, gameStatus: game.gameStatus, gameStatusText: game.gameStatusText,
    period: game.period, gameClock: game.gameClock,
    homeTeam: { teamTricode: game.homeTeam.teamTricode, score: game.homeTeam.score },
    awayTeam: { teamTricode: game.awayTeam.teamTricode, score: game.awayTeam.score } }
}

async function sourceSelection(source: typeof event, nbaTime = now, nbaBox = box) {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input)
    calls.push(url.pathname)
    if (url.hostname === 'site.api.espn.com') return Response.json(url.pathname.endsWith('scoreboard') ? {events:[source]} : summary(source))
    return Response.json(url.pathname.includes('scoreboard')
      ? {meta:{time:new Date(nbaTime).toISOString()},scoreboard:{games:[nbaBox]}}
      : {meta:{time:new Date(nbaTime).toISOString()},game:nbaBox})
  })
  const response = await createLiveHandler({now:()=>now})(new Request(`http://local/api/live/${date}`))
  return {response,body:await response.json(),calls}
}

function unsyncedFinal(route: 'source' | 'deployed') {
  const final = { ...box, gameStatus: 3, period: 4, gameClock: '', gameStatusText: 'Final',
    homeTeam: { ...box.homeTeam, score: 30, statistics: { points: 30 }, players: [
      { ...box.homeTeam.players[0], statistics: { ...stats, points: 22 } },
      { ...box.homeTeam.players[0], personId: 12, statistics: { ...stats, points: 8 } },
    ] } }
  const sibling = liveBox('0022600002', 'LAL', 'GSW')
  let clock = now
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.hostname === 'site.api.espn.com') return Response.json({ events: [] })
    const meta = { time: new Date(clock).toISOString() }
    if (url.pathname.includes('scoreboard')) return Response.json({ meta, scoreboard: { games: [boardRow(final), boardRow(sibling)] } })
    return Response.json({ meta, game: url.pathname.endsWith(`boxscore_${final.gameId}.json`) ? final : sibling })
  })
  const handler = createLiveHandler({ now: () => clock })
  // Vercel runs the tracked bundle, not the source handler exercised by local development.
  if (route === 'deployed') vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(now)
  const deployed = route === 'deployed' ? bundledLiveHandler() : null
  const saved = {
    selectedDate: date, liveStats: {}, matchup: { id: 'm', myMemberId: 'a', opponentMemberId: 'b' },
    todaysGames: [{ id: 'g', nba_game_id: final.gameId, game_date: date, home_team: 'BOS', away_team: 'NYK', status: 'InProgress' }],
    liveBasis: [{ id: 'm', homeMemberId: 'a', awayMemberId: 'b', homePoints: 0, awayPoints: 0, finalized: false,
      players: [{ playerId: 'one', memberId: 'a', team: 'BOS', nbaId: '10', gameId: final.gameId, savedAt: 0, savedPoints: 0, starter: true }] }],
  } as unknown as Parameters<typeof liveScoreView>[0]
  let poll: LiveSnapshot | null = null
  async function read(elapsed: number) {
    clock = now + elapsed
    let snapshot: LiveSnapshot
    if (deployed) {
      vi.setSystemTime(clock)
      snapshot = await readBundled(deployed)
    } else {
      const response = await handler(new Request(`http://local/api/live/${date}`))
      expect(response.status).toBe(200)
      snapshot = await response.json()
    }
    poll = keepNewestGames(poll, snapshot)
    return { snapshot, view: liveScoreView(saved, poll, { points: 1 }, clock) }
  }
  return { final, read }
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

type BundledHandler = (request: { url?: string; method?: string }, response: {
  statusCode: number
  setHeader(name: string, value: string): void
  end(body?: string): void
}) => Promise<void>

function bundledLiveHandler(): BundledHandler {
  const require = createRequire(import.meta.url)
  const path = require.resolve('../api/live/[date].js')
  delete require.cache[path]
  return (require(path) as { default: BundledHandler }).default
}

async function readBundled(handler: BundledHandler) {
  let body = ''
  const response = { statusCode: 0, setHeader: () => {}, end: (value?: string) => { body = value ?? '' } }
  await handler({ url: `/api/live/${date}`, method: 'GET' }, response)
  if (response.statusCode !== 200) throw new Error(`Bundled live route returned ${response.statusCode}`)
  return JSON.parse(body)
}

it('answers a repeat read of the same snapshot with 304 and no body', async () => {
  const handler = createLiveHandler({ now: () => now, disabled: () => true })
  const url = `http://local/api/live/${date}`
  const first = await handler(new Request(url))
  const again = await handler(new Request(url, { headers: { 'if-none-match': first.headers.get('etag')! } }))
  expect(again.status).toBe(304)
  expect(await again.text()).toBe('')
})

function halftimeRefreshFeed(clock: { value: number }, halftimeClock: string) {
  const halftime = liveBox('0022600201','BOS','NYK',{period:2,clock:halftimeClock,statusText:'Halftime'})
  const midquarter = liveBox('0022600202','LAL','GSW',{period:2,clock:'PT05M30S',statusText:'Q2'})
  const boxes = [halftime, midquarter]
  const boards = boxes.map(boardRow)
  const calls: string[] = []
  let resumed = false
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.hostname === 'site.api.espn.com') return Response.json({events:[]})
    calls.push(url.pathname)
    const meta = {time:new Date(clock.value).toISOString()}
    if (url.pathname.includes('scoreboard')) return Response.json({meta,scoreboard:{games:boards}})
    const box = boxes.find(item => url.pathname.endsWith(`boxscore_${item.gameId}.json`))!
    const game = resumed && box.gameId === halftime.gameId ? {...box,period:3,gameClock:'PT11M52S',gameStatusText:'Q3 11:52'} : box
    return Response.json({meta,game})
  })
  return {
    advance: (ms: number) => { clock.value += ms },
    resume: () => { resumed = true },
    boxFetches: (id: string) => calls.filter(path => path.endsWith(`boxscore_${id}.json`)).length,
    halftimeId: halftime.gameId,
    midquarterId: midquarter.gameId,
  }
}

const halftimeClocks = [{ label: 'PT00M00.00S', value: 'PT00M00.00S' }, { label: 'empty clock', value: '' }]

describe('public live route', () => {
  it('skips the large ESPN summary when a current NBA box agrees with its scoreboard', async () => {
    const result = await sourceSelection(structuredClone(event))
    expect(result.body.games[0].source).toBe('nba')
    expect(result.body.games[0].statusText).toBe('Q1')
    expect(result.calls.some(path=>path.endsWith('/summary'))).toBe(false)
    expect(result.calls).toHaveLength(3)
  })

  it('publishes the feed status text so halftime is never rebuilt as a quarter countdown', async () => {
    const half = { ...box, gameStatusText: 'Halftime', period: 2, gameClock: 'PT00M00.00S' }
    const halftime = structuredClone(event)
    halftime.status = { period: 2, displayClock: '0:00', type: { state: 'in' } }
    halftime.competitions[0].status = halftime.status
    const result = await sourceSelection(halftime, now, half)
    expect(result.body.games[0].statusText).toBe('Halftime')
  })

  it('republishes a status-text-only change instead of reusing the unchanged snapshot', async () => {
    let clock = now
    let statusText = 'End of 2nd Qtr'
    const halftime = structuredClone(event)
    halftime.status = { period: 2, displayClock: '0:00', type: { state: 'in' } }
    halftime.competitions[0].status = halftime.status
    const paused = { ...box, period: 2, gameClock: 'PT00M00.00S' }
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.hostname === 'site.api.espn.com') return Response.json(url.pathname.endsWith('scoreboard') ? { events: [halftime] } : summary(halftime))
      const game = { ...paused, gameStatusText: statusText }
      return Response.json(url.pathname.includes('scoreboard')
        ? { meta: { time: new Date(clock).toISOString() }, scoreboard: { games: [game] } }
        : { meta: { time: new Date(clock).toISOString() }, game })
    })
    const handler = createLiveHandler({ now: () => clock })
    const read = async () => (await handler(new Request(`http://local/api/live/${date}`))).json()
    expect((await read()).games[0].statusText).toBe('End of 2nd Qtr')
    statusText = 'Halftime'
    clock += 21000
    expect((await read()).games[0].statusText).toBe('Halftime')
  })

  it('republishes an ESPN detail-only status change when the NBA box is unavailable', async () => {
    let clock = now
    let detail = 'End of 2nd Qtr'
    const source = () => {
      const game = structuredClone(event)
      game.status = { period: 2, displayClock: '0:00', type: { state: 'in', detail } } as typeof event.status
      game.competitions[0].status = game.status
      return game
    }
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.hostname === 'cdn.nba.com') return Response.json({}, { status: 503 })
      const current = source()
      return Response.json(url.pathname.endsWith('scoreboard') ? { events: [current] } : summary(current))
    })
    const handler = createLiveHandler({ now: () => clock })
    const read = async () => (await handler(new Request(`http://local/api/live/${date}`))).json()
    expect((await read()).games[0].statusText).toBe('End of 2nd Qtr')
    detail = 'Halftime'
    clock += 21000
    expect((await read()).games[0].statusText).toBe('Halftime')
  })

  it('republishes a box-only Halftime then Final transition while the scoreboard row stays unchanged', async () => {
    let clock = now
    const paused = liveBox('0022600101','BOS','NYK',{period:2,clock:'PT00M00.00S',statusText:'End of 2nd Qtr'})
    let board = boardRow(paused)
    let nba = paused
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.hostname === 'site.api.espn.com') return Response.json({events:[]})
      const meta = {time:new Date(clock).toISOString()}
      return Response.json(url.pathname.includes('scoreboard') ? {meta,scoreboard:{games:[board]}} : {meta,game:nba})
    })
    const handler = createLiveHandler({now:()=>clock})
    const read = async (step: number) => { clock += step; return (await handler(new Request(`http://local/api/live/${date}`))).json() }
    expect((await read(0)).games[0].statusText).toBe('End of 2nd Qtr')
    nba = {...paused,gameStatusText:'Halftime'}
    expect((await read(21000)).games[0].statusText).toBe('Halftime')
    board = boardRow({...paused,period:4,gameClock:'PT00M00.00S',gameStatusText:'Q4 0:00'})
    nba = {...paused,period:4,gameClock:'PT00M00.00S',gameStatusText:'End of 4th Qtr'}
    expect((await read(21000)).games[0].statusText).toBe('End of 4th Qtr')
    nba = {...nba,gameStatus:3,gameStatusText:'Final'}
    expect((await read(21000)).games[0]).toMatchObject({status:'Final',statusText:'Final'})
  })

  it('revalidates live boxes on the next origin refresh while keeping final games cached across ten simultaneous games', async () => {
    let clock = now
    const boxes = Array.from({length:10},(_,index)=> liveBox(`00226002${String(index).padStart(2,'0')}`,'BOS','NYK',
      index === 0 ? {period:2,clock:'PT00M00.00S',statusText:'End of 2nd Qtr'} : {gameStatus:3,period:4,clock:'PT00M00.00S',statusText:'Final'}))
    const boards = boxes.map(boardRow)
    const calls: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.hostname === 'site.api.espn.com') return Response.json({events:[]})
      calls.push(url.pathname)
      const meta = {time:new Date(clock).toISOString()}
      if (url.pathname.includes('scoreboard')) return Response.json({meta,scoreboard:{games:boards}})
      const game = boxes.find(item => url.pathname.endsWith(`boxscore_${item.gameId}.json`))
      return Response.json({meta,game})
    })
    const handler = createLiveHandler({now:()=>clock})
    const boxFetches = (id: string) => calls.filter(path => path.endsWith(`boxscore_${id}.json`)).length
    await handler(new Request(`http://local/api/live/${date}`))
    expect(boxes.map(item => boxFetches(item.gameId))).toEqual(Array(10).fill(1))
    clock += 21000
    await handler(new Request(`http://local/api/live/${date}`))
    expect(boxFetches(boxes[0].gameId)).toBe(2)
    expect(boxes.slice(1).map(item => boxFetches(item.gameId))).toEqual(Array(9).fill(1))
  })

  it.each(halftimeClocks)('refreshes an unchanged Halftime scoreboard and live midquarter box on the next origin tick ($label)', async ({value}) => {
    const clock = { value: now }
    const feed = halftimeRefreshFeed(clock, value)
    const handler = createLiveHandler({now:()=>clock.value})
    const read = async () => (await handler(new Request(`http://local/api/live/${date}`))).json()
    const first = await read()
    expect(first.games.find((game: {id:string}) => game.id === feed.halftimeId).statusText).toBe('Halftime')
    feed.resume()
    feed.advance(21000)
    const next = await read()
    expect(next.games.find((game: {id:string}) => game.id === feed.halftimeId).statusText).toBe('Q3 11:52')
    expect(next.games.find((game: {id:string}) => game.id === feed.midquarterId).statusText).toBe('Q2')
    expect(feed.boxFetches(feed.halftimeId)).toBe(2)
    expect(feed.boxFetches(feed.midquarterId)).toBe(2)
  })

  it.each(halftimeClocks)('keeps the bundled live route in parity for Halftime and live refresh ($label)', async ({value}) => {
    const clock = { value: now }
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock.value)
    try {
      const feed = halftimeRefreshFeed(clock, value)
      const handler = bundledLiveHandler()
      const first = await readBundled(handler)
      expect(first.games.find((game: {id:string}) => game.id === feed.halftimeId).statusText).toBe('Halftime')
      feed.resume()
      feed.advance(21000)
      const next = await readBundled(handler)
      expect(next.games.find((game: {id:string}) => game.id === feed.halftimeId).statusText).toBe('Q3 11:52')
      expect(next.games.find((game: {id:string}) => game.id === feed.midquarterId).statusText).toBe('Q2')
      expect(feed.boxFetches(feed.halftimeId)).toBe(2)
      expect(feed.boxFetches(feed.midquarterId)).toBe(2)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('falls back past blank NBA status text to the board and ESPN detail', async () => {
    const run = async (options: {boardText?: string; boxText?: string; period?: number; clock?: string; events?: (typeof event)[]; nbaAvailable?: boolean} = {}) => {
      const game = liveBox('0022600301','BOS','NYK',{statusText:options.boxText ?? '',period:options.period,clock:options.clock})
      const board = {...boardRow(game),gameStatusText:options.boardText ?? ''}
      const events = options.events ?? []
      vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        const url = new URL(input instanceof Request ? input.url : input)
        if (url.hostname === 'site.api.espn.com') return Response.json(url.pathname.endsWith('scoreboard') ? {events} : summary(events[0]))
        if (options.nbaAvailable === false) return Response.json({}, {status:503})
        const meta = {time:new Date(now).toISOString()}
        return Response.json(url.pathname.includes('scoreboard') ? {meta,scoreboard:{games:[board]}} : {meta,game})
      })
      const response = await createLiveHandler({now:()=>now})(new Request(`http://local/api/live/${date}`))
      return (await response.json()).games[0]
    }
    expect((await run()).statusText).toBeUndefined()
    expect((await run({boxText:'   ',boardText:'Q2 0:00'})).statusText).toBe('Q2 0:00')
    const halftime = structuredClone(event)
    halftime.status = {period:2,displayClock:'0:00',type:{state:'in',detail:'Halftime'}} as typeof event.status
    halftime.competitions[0].status = halftime.status
    expect((await run({boxText:'',boardText:'   ',period:2,clock:'PT00M00.00S',events:[halftime]})).statusText).toBe('Halftime')
    const blankDetail = structuredClone(event)
    blankDetail.status = {period:1,displayClock:'7:00',type:{state:'in',detail:'   '}} as typeof event.status
    blankDetail.competitions[0].status = blankDetail.status
    expect((await run({boxText:'',boardText:'',events:[blankDetail],nbaAvailable:false})).statusText).toBe('7:00 Q1')
  })

  it('reads ESPN when the NBA source is old or the scoreboard is ahead', async () => {
    const old = await sourceSelection(structuredClone(event),now-20000)
    expect(old.calls.some(path=>path.endsWith('/summary'))).toBe(true)
    expect(old.body.games[0].source).toBe('espn')
    const ahead = structuredClone(event)
    ahead.status.displayClock = '6:30'
    ahead.competitions[0].competitors[0].score = '6'
    const result = await sourceSelection(ahead,now-1000)
    expect(result.calls.some(path=>path.endsWith('/summary'))).toBe(true)
    expect(result.body.games[0].home.score).toBe(6)
    expect(result.body.games[0].source).toBe('espn')
  })

  it('keeps a complete NBA final without reading an ESPN summary', async () => {
    const final = {...structuredClone(box),gameStatus:3}
    const result = await sourceSelection(structuredClone(event),now-600000,final)
    expect(result.body.games[0]).toMatchObject({source:'nba',status:'Final'})
    expect(result.calls.some(path=>path.endsWith('/summary'))).toBe(false)
  })

  it.each(['source', 'deployed'] as const)('%s withholds a public final when player and board totals agree but team statistics disagree', async route => {
    const { final, read } = unsyncedFinal(route)
    final.homeTeam.score = 28
    final.homeTeam.players[0].statistics.points = 20
    const rejected = await read(0)
    expect.soft(rejected.snapshot.unavailable).toEqual([final.gameId])
    expect.soft(rejected.view.todaysGames[0].status).toBe('InProgress')
    expect.soft(rejected.view).toMatchObject({ delayed: true, matchup: { myPoints: 0 } })
    final.homeTeam.statistics.points = 28
    const recovered = await read(21000)
    expect(recovered.view.todaysGames[0].status).toBe('Final')
    expect(recovered.view).toMatchObject({ delayed: false, matchup: { myPoints: 20 } })
  })

  it.each(['source', 'deployed'] as const)('%s rechecks an unsynced final for scorer corrections with unchanged team totals', async route => {
    const { final, read } = unsyncedFinal(route)
    const first = await read(0)
    expect(first.view).toMatchObject({ delayed: false, matchup: { myPoints: 22 } })
    final.homeTeam.players[0].statistics.points = 20
    final.homeTeam.players[1].statistics.points = 10
    const corrected = await read(11 * 60000)
    expect(corrected.view).toMatchObject({ delayed: false, matchup: { myPoints: 20 }, liveStats: { one: { points: 20 } } })
    expect(corrected.view.todaysGames[0]).toMatchObject({ status: 'Final', home_score: 30 })
  })

  it('shares a live game within the 20s refresh window, revalidates on the next origin tick, and reuses completion-pending for five minutes', async () => {
    let clock = now
    const source = structuredClone(event)
    const calls: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      calls.push(url.pathname)
      if (url.hostname === 'site.api.espn.com') return Response.json(url.pathname.endsWith('scoreboard') ? {events:[source]} : summary(source))
      return Response.json({}, {status:403})
    })
    const handler = createLiveHandler({now:()=>clock})
    const summaries = () => calls.filter(path=>path.endsWith('/summary')).length
    const read = async (step: number) => { clock += step; return (await handler(new Request(`http://local/api/live/${date}`))).json() }
    expect((await read(0)).games[0].home.score).toBe(5)
    await read(10000)
    expect(summaries()).toBe(1)
    await read(10000)
    expect(summaries()).toBe(2)
    source.status = source.competitions[0].status = {period:1,displayClock:'6:40',type:{state:'in'}}
    source.competitions[0].competitors[0].score = '7'
    expect((await read(20000)).games[0].home.score).toBe(7)
    expect(summaries()).toBe(3)
    source.status = source.competitions[0].status = {period:4,displayClock:'0:00',type:{state:'post',completed:true}} as typeof source.status
    expect((await read(20000)).games[0].completionPending).toBe(true)
    for (let step = 0; step < 4; step++) await read(61000)
    expect(summaries()).toBe(4)
    await read(61000)
    expect(summaries()).toBe(5)
  })

  it('uses ESPN when an NBA player line is incomplete even if team points still agree', async () => {
    const incomplete = structuredClone(box)
    delete (incomplete.homeTeam.players[0].statistics as Partial<typeof stats>).reboundsTotal
    const result = await sourceSelection(structuredClone(event),now,incomplete)
    expect(result.body.games[0].source).toBe('espn')
  })
  it('returns only compact public source data and cache headers without any database request', async () => {
    const requests: URL[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input)
      requests.push(url)
      expect(new Headers(init?.headers).has('authorization')).toBe(false)
      if (url.hostname === 'site.api.espn.com') return Response.json({ events: [] })
      expect(url.hostname).toBe('cdn.nba.com')
      return Response.json(url.pathname.includes('scoreboard')
        ? { meta: { time: new Date(now).toISOString() }, scoreboard: { games: [box] } }
        : { meta: { time: new Date(now).toISOString() }, game: box })
    })
    const response = await createLiveHandler({ now: () => now })(new Request(`http://local/api/live/${date}`))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('s-maxage=20')
    expect(response.headers.get('cache-control')).toContain('stale-while-revalidate=10')
    expect(response.headers.get('cache-control')).toContain('stale-if-error=90')
    expect(response.headers.has('set-cookie')).toBe(false)
    const text = await response.text()
    const result = JSON.parse(text)
    expect(result.games[0]).toMatchObject({ nbaId: box.gameId, source: 'nba', status: 'InProgress' })
    expect(result.games[0].home.players[0]).toHaveLength(15)
    expect(text).not.toMatch(/Public player|memberId|leagueId|playerId|supabase|authorization/i)
    expect(requests).toHaveLength(3)
    expect(new TextEncoder().encode(text).length).toBeLessThan(10000)
  })

  it('uses the existing ESPN parser when NBA is unavailable', async () => {
    const board = JSON.parse(readFileSync('tests/fixtures/live-espn/2026-10-30T01-00-49.445Z-scoreboard.json','utf8')).payload
    board.events = board.events.filter((event: { id: string }) => event.id === '401909893')
    const summary = JSON.parse(readFileSync('tests/fixtures/live-espn/2026-10-30T01-00-49.554Z-summary-401909893.json','utf8')).payload
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.hostname === 'cdn.nba.com') return Response.json({}, {status:403})
      expect(url.hostname).toBe('site.api.espn.com')
      return Response.json(url.pathname.endsWith('scoreboard') ? board : summary)
    })
    const handler = createLiveHandler({ now: () => Date.parse('2026-10-30T01:00:49.554Z') })
    const response = await handler(new Request('http://local/api/live/2026-10-29'))
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result.games[0]).toMatchObject({ source: 'espn', espnId: '401909893', nbaId: null, status: 'InProgress' })
    expect(result.games[0].home.players.length).toBeGreaterThan(5)
  })

  it('the server off switch avoids provider fetches and selects the previous path', async () => {
    const source = vi.fn()
    const response = await createLiveHandler({ now: () => now, disabled: () => true, source })(new Request(`http://local/api/live/${date}`))
    expect((await response.json()).mode).toBe('database')
    expect(source).not.toHaveBeenCalled()
  })

  it('rejects unbounded dates, query variants, and write methods before provider work', async () => {
    const source = vi.fn()
    const handler = createLiveHandler({ now: () => now, source })
    expect((await handler(new Request('http://local/api/live/2000-01-01'))).status).toBe(400)
    expect((await handler(new Request(`http://local/api/live/${date}?random=1`))).status).toBe(400)
    expect((await handler(new Request(`http://local/api/live/${date}`, {method:'POST'}))).status).toBe(405)
    expect(source).not.toHaveBeenCalled()
  })

  it('returns a cache-safe error on source failure', async () => {
    const response = await createLiveHandler({ now: () => now, source: async () => { throw new Error('provider details') } })(new Request(`http://local/api/live/${date}`))
    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).not.toContain('provider details')
  })

  it('bounds an origin fallback when the CDN does not support stale-if-error', async () => {
    let clock = now
    let failed = false
    const source = async () => {
      if (failed) throw new Error('outage')
      return { version: 1 as const, mode: 'public' as const, date, capturedAt: clock, games: [] }
    }
    const handler = createLiveHandler({ now: () => clock, source })
    const request = () => new Request(`http://local/api/live/${date}`)
    await handler(request())
    failed = true
    clock += 46000
    const fallback = await handler(request())
    expect(fallback.status).toBe(200)
    expect((await fallback.json()).capturedAt).toBe(now)
    expect(fallback.headers.get('cache-control')).toContain('s-maxage=20')
    clock = now + 119001
    expect((await handler(request())).headers.get('cache-control')).toContain('s-maxage=1')
    clock = now + 120001
    expect((await handler(request())).status).toBe(503)
  })

  it('coalesces concurrent origin requests and caps response size below platform limits', async () => {
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const source = vi.fn(async () => { await wait; return { version: 1 as const, mode: 'public' as const, date, capturedAt: now, games: [] } })
    const handler = createLiveHandler({ now: () => now, source })
    const requests = [handler(new Request(`http://local/api/live/${date}`)),handler(new Request(`http://local/api/live/${date}`))]
    release()
    expect((await Promise.all(requests)).every(response => response.ok)).toBe(true)
    expect(source).toHaveBeenCalledTimes(1)
    const large = createLiveHandler({ now: () => now, source: async () => ({ version: 1,mode:'public',date,capturedAt:now,games:[],padding:'x'.repeat(1000000) }) })
    expect((await large(new Request(`http://local/api/live/${date}`))).status).toBe(503)
  })

  type HalftimeFeedOptions = { nbaTime?: number; espn?: 'halftime' | 'ahead' | 'none'; fail?: string; extra?: ReturnType<typeof liveBox> }

  function halftimeFeed(options: HalftimeFeedOptions = {}) {
    const { nbaTime = now, espn = 'halftime', fail, extra } = options
    const half = liveBox('0022600401','BOS','NYK',{period:2,clock:'',statusText:'Halftime'})
    const games = extra ? [half, extra] : [half]
    const boards = games.map(boardRow)
    const calls: string[] = []
    const espnSource = (state: 'halftime' | 'ahead') => {
      const source = structuredClone(event)
      source.status = { period: state === 'ahead' ? 3 : 2, displayClock: state === 'ahead' ? '11:52' : '0:00',
        type: { state: 'in', detail: state === 'ahead' ? 'Q3 11:52' : 'Halftime' } } as typeof event.status
      source.competitions[0].status = source.status
      return source
    }
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      calls.push(url.pathname)
      if (url.hostname === 'site.api.espn.com') {
        if (espn === 'none') return Response.json({ events: [] })
        const source = espnSource(espn)
        return Response.json(url.pathname.endsWith('scoreboard') ? { events: [source] } : summary(source))
      }
      const meta = { time: new Date(nbaTime).toISOString() }
      if (url.pathname.includes('scoreboard')) return Response.json({ meta, scoreboard: { games: boards } })
      const game = games.find(item => url.pathname.endsWith(`boxscore_${item.gameId}.json`))
      if (!game || game.gameId === fail) return Response.json({}, { status: 503 })
      return Response.json({ meta, game })
    })
    return { half, summaries: () => calls.filter(path => path.endsWith('/summary')).length }
  }

  it('serves a halftime game with a blank NBA clock instead of failing the route', async () => {
    const feed = halftimeFeed()
    const response = await createLiveHandler({ now: () => now })(new Request(`http://local/api/live/${date}`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.games).toHaveLength(1)
    expect(body.games[0]).toMatchObject({ nbaId: feed.half.gameId, source: 'nba', status: 'InProgress', statusText: 'Halftime' })
    expect(body.unavailable).toBeUndefined()
    expect(feed.summaries()).toBe(0)
  })

  it('falls back to the ESPN summary when a blank-clock halftime game is behind', async () => {
    const feed = halftimeFeed({ nbaTime: now - 20000, espn: 'ahead' })
    const response = await createLiveHandler({ now: () => now })(new Request(`http://local/api/live/${date}`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.games[0]).toMatchObject({ source: 'espn', status: 'InProgress', statusText: 'Q3 11:52' })
    expect(feed.summaries()).toBe(1)
  })

  it('retains a blank-clock halftime game alongside a healthy game without marking the slate unavailable', async () => {
    const extra = liveBox('0022600402','LAL','GSW',{period:2,clock:'PT05M30S',statusText:'Q2'})
    halftimeFeed({ extra })
    const response = await createLiveHandler({ now: () => now })(new Request(`http://local/api/live/${date}`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.games.map((game: { statusText: string }) => game.statusText).sort()).toEqual(['Halftime','Q2'])
    expect(body.unavailable).toBeUndefined()
  })

  it('retains a valid halftime game when another game fails both providers', async () => {
    const failing = liveBox('0022600402','LAL','GSW',{period:2,clock:'PT05M30S',statusText:'Q2'})
    const feed = halftimeFeed({ extra: failing, fail: failing.gameId })
    const response = await createLiveHandler({ now: () => now })(new Request(`http://local/api/live/${date}`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.games.map((game: { nbaId: string }) => game.nbaId)).toEqual([feed.half.gameId])
    expect(body.unavailable).toEqual([failing.gameId])
  })

  it('keeps the bundled route in parity for a fresh blank-clock halftime game', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      halftimeFeed()
      const body = await readBundled(bundledLiveHandler())
      expect(body.games).toHaveLength(1)
      expect(body.games[0].statusText).toBe('Halftime')
      expect(body.unavailable).toBeUndefined()
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('keeps the bundled route in parity when a blank-clock halftime game is behind', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      halftimeFeed({ nbaTime: now - 20000, espn: 'ahead' })
      const body = await readBundled(bundledLiveHandler())
      expect(body.games).toHaveLength(1)
      expect(body.games[0].statusText).toBe('Q3 11:52')
      expect(body.unavailable).toBeUndefined()
    } finally {
      nowSpy.mockRestore()
    }
  })

  it.each([
    { statusText: 'Half', period: 2, nextPeriod: 3, nextStatus: 'Q3 11:52' },
    { statusText: 'End Q1', period: 1, nextPeriod: 2, nextStatus: 'Q2 11:50' },
    { statusText: 'End of 3rd Qtr', period: 3, nextPeriod: 4, nextStatus: 'Q4 11:55' },
  ])('serves blank-clock $statusText without 503, clears onCourt, and refreshes on the next origin tick', async ({ statusText, period, nextPeriod, nextStatus }) => {
    let clock = now
    let resumed = false
    const paused = liveBox('0022600411', 'BOS', 'NYK', { period, clock: '', statusText })
    paused.homeTeam.players[0] = { ...paused.homeTeam.players[0], oncourt: '1' } as typeof paused.homeTeam.players[0]
    const board = boardRow(paused)
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.hostname === 'site.api.espn.com') return Response.json({ events: [] })
      const meta = { time: new Date(clock).toISOString() }
      if (url.pathname.includes('scoreboard')) return Response.json({ meta, scoreboard: { games: [board] } })
      const game = resumed ? { ...paused, period: nextPeriod, gameClock: 'PT11M50S', gameStatusText: nextStatus } : paused
      return Response.json({ meta, game })
    })
    const handler = createLiveHandler({ now: () => clock })
    const first = await handler(new Request(`http://local/api/live/${date}`))
    expect(first.status).toBe(200)
    const firstBody = await first.json()
    expect(firstBody.games[0]).toMatchObject({ statusText, status: 'InProgress' })
    expect(firstBody.games[0].onCourt).toBeUndefined()
    resumed = true
    clock += 21000
    const next = await handler(new Request(`http://local/api/live/${date}`))
    expect(next.status).toBe(200)
    expect((await next.json()).games[0].statusText).toBe(nextStatus)
  })

  it('never borrows a running ESPN clock for an NBA box with blank clock and text', async () => {
    const blankNba = liveBox('0022600412', 'BOS', 'NYK', { period: 1, clock: '', statusText: '' })
    const espnRunning = structuredClone(event)
    espnRunning.status = { period: 2, displayClock: '5:00', type: { state: 'in', detail: 'Q2 5:00' } } as typeof event.status
    espnRunning.competitions[0].status = espnRunning.status
    const calls: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      calls.push(url.pathname)
      if (url.hostname === 'site.api.espn.com') {
        return Response.json(url.pathname.endsWith('scoreboard') ? { events: [espnRunning] } : summary(espnRunning))
      }
      const meta = { time: new Date(now).toISOString() }
      return Response.json(url.pathname.includes('scoreboard') ? { meta, scoreboard: { games: [boardRow(blankNba)] } } : { meta, game: blankNba })
    })
    const response = await createLiveHandler({ now: () => now })(new Request(`http://local/api/live/${date}`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.games[0]).toMatchObject({ source: 'espn', statusText: 'Q2 5:00' })
    expect(calls.some(path => path.endsWith('/summary'))).toBe(true)
  })

  it('prefers ESPN Halftime over a preloaded NBA Q3 12:00 clock on unchanged score and suppresses onCourt until play resumes', async () => {
    let clock = now
    let resumed = false
    const preloaded = liveBox('0022600463', 'BOS', 'NYK', { period: 3, clock: 'PT12M00.00S', statusText: 'Q3 12:00' })
    preloaded.homeTeam.players[0] = { ...preloaded.homeTeam.players[0], oncourt: '1' } as typeof preloaded.homeTeam.players[0]
    const espnHalf = structuredClone(event)
    espnHalf.status = { period: 2, displayClock: '0.0', type: { state: 'in', detail: 'Halftime' } } as typeof event.status
    espnHalf.competitions[0].status = espnHalf.status
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.hostname === 'site.api.espn.com') return Response.json({ events: [espnHalf] })
      const meta = { time: new Date(clock).toISOString() }
      const current = resumed ? { ...preloaded, gameClock: 'PT11M49.00S', gameStatusText: 'Q3 11:49' } : preloaded
      return Response.json(url.pathname.includes('scoreboard') ? { meta, scoreboard: { games: [boardRow(current)] } } : { meta, game: current })
    })
    const handler = createLiveHandler({ now: () => clock })
    const first = await (await handler(new Request(`http://local/api/live/${date}`))).json()
    expect(first.games[0]).toMatchObject({ source: 'nba', period: 2, clock: 'PT0M00S', statusText: 'Halftime' })
    expect(first.games[0].onCourt).toBeUndefined()
    resumed = true
    clock += 21000
    const next = await (await handler(new Request(`http://local/api/live/${date}`))).json()
    expect(next.games[0]).toMatchObject({ source: 'nba', period: 3, clock: 'PT11M49.00S', statusText: 'Q3 11:49', onCourt: [String(preloaded.homeTeam.players[0].personId)] })
  })

  it('revalidates a warm live box on the next 20s refresh even when both scoreboards are unchanged', async () => {
    let clock = now
    const initial = liveBox('0022600464', 'BOS', 'NYK', { period: 3, clock: 'PT05M19.00S', statusText: 'Q3 5:19' })
    const homeStarter = initial.homeTeam.players[0] as typeof initial.homeTeam.players[0] & { oncourt?: string }
    const homeSub = { ...structuredClone(homeStarter), personId: homeStarter.personId + 100, statistics: { ...stats, points: 0, fieldGoalsMade: 0, fieldGoalsAttempted: 0, threePointersMade: 0, threePointersAttempted: 0 }, oncourt: '0' }
    homeStarter.oncourt = '1'
    initial.homeTeam.players.push(homeSub)
    const board = boardRow(initial)
    let boxUpdated = false
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.hostname === 'site.api.espn.com') return Response.json({ events: [] })
      const meta = { time: new Date(clock).toISOString() }
      if (url.pathname.includes('scoreboard')) return Response.json({ meta, scoreboard: { games: [board] } })
      const current = structuredClone(initial)
      if (boxUpdated) {
        current.homeTeam.score = (current.homeTeam.score ?? 0) + 1
        current.homeTeam.players[0].statistics = {
          ...current.homeTeam.players[0].statistics,
          points: (current.homeTeam.players[0].statistics.points ?? 0) + 1,
          freeThrowsMade: 1,
          freeThrowsAttempted: 1,
          steals: 3,
        }
        ;(current.homeTeam.players[0] as { oncourt?: string }).oncourt = '0'
        ;(current.homeTeam.players[1] as { oncourt?: string }).oncourt = '1'
        current.gameClock = 'PT05M17.00S'
        current.gameStatusText = 'Q3 5:17'
      }
      return Response.json({ meta, game: current })
    })
    const handler = createLiveHandler({ now: () => clock })
    const first = await (await handler(new Request(`http://local/api/live/${date}`))).json()
    const initialHomeScore = first.games[0].home.score
    expect(first.games[0].onCourt).toEqual([String(homeStarter.personId)])
    boxUpdated = true
    clock += 21000
    const next = await (await handler(new Request(`http://local/api/live/${date}`))).json()
    expect(next.games[0].home.score).toBe(initialHomeScore + 1)
    expect(next.games[0].home.players[0][4]).toBe(3)
    expect(next.games[0].statusText).toBe('Q3 5:17')
    expect(next.games[0].onCourt).toEqual([String(homeSub.personId)])
  })

  it('reuses a verified same-day NBA game ID on a transient NBA scoreboard timeout', async () => {
    let clock = now
    let boardDown = false
    const nbaGame = liveBox('0022600465', 'BOS', 'NYK', { period: 4, clock: 'PT03M24.00S', statusText: 'Q4 3:24' })
    const espnLive = structuredClone(event)
    espnLive.status = { period: 4, displayClock: '3:24', type: { state: 'in', detail: '3:24 - 4th Quarter' } } as typeof event.status
    espnLive.competitions[0].status = espnLive.status
    const calls: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      calls.push(url.pathname)
      if (url.hostname === 'site.api.espn.com') {
        return Response.json(url.pathname.endsWith('scoreboard') ? { events: [espnLive] } : summary(espnLive))
      }
      if (url.pathname.includes('scoreboard') && boardDown) return Response.json({}, { status: 503 })
      const meta = { time: new Date(clock).toISOString() }
      return Response.json(url.pathname.includes('scoreboard') ? { meta, scoreboard: { games: [boardRow(nbaGame)] } } : { meta, game: nbaGame })
    })
    const handler = createLiveHandler({ now: () => clock })
    const warm = await (await handler(new Request(`http://local/api/live/${date}`))).json()
    expect(warm.games[0]).toMatchObject({ id: '0022600465', source: 'nba' })
    boardDown = true
    clock += 21000
    const recovered = await (await handler(new Request(`http://local/api/live/${date}`))).json()
    expect(recovered.games[0]).toMatchObject({ id: '0022600465', nbaId: '0022600465', source: 'nba' })
    expect(calls.some(path => path.endsWith('/summary'))).toBe(false)
  })

  it('refuses an older higher ESPN score when an inconsistent NBA box reflects a score reversal', async () => {
    const reversalNba = liveBox('0022600466', 'BOS', 'NYK', { period: 4, clock: 'PT01M00.00S', statusText: 'Q4 1:00' })
    // Score dropped from 5 to 2 while player sum is still 5.
    reversalNba.homeTeam.score = 2
    const espnOlder = structuredClone(event)
    espnOlder.status = { period: 4, displayClock: '1:07', type: { state: 'in', detail: '1:07 - 4th Quarter' } } as typeof event.status
    espnOlder.competitions[0].status = espnOlder.status
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.hostname === 'site.api.espn.com') {
        return Response.json(url.pathname.endsWith('scoreboard') ? { events: [espnOlder] } : summary(espnOlder))
      }
      const meta = { time: new Date(now).toISOString() }
      return Response.json(url.pathname.includes('scoreboard') ? { meta, scoreboard: { games: [boardRow(reversalNba)] } } : { meta, game: reversalNba })
    })
    const response = await createLiveHandler({ now: () => now })(new Request(`http://local/api/live/${date}`))
    expect(response.status).toBe(503)
  })

  it('keeps unknown dash ESPN minutes nullable in the compact public line instead of rejecting the game', async () => {
    const espnOnly = structuredClone(event)
    const dashedSummary = summary(espnOnly)
    const minIdx = dashedSummary.boxscore.players[0].statistics[0].names.indexOf('MIN')
    dashedSummary.boxscore.players[0].statistics[0].athletes[0].stats[minIdx] = '-'
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.hostname === 'cdn.nba.com') return Response.json({}, { status: 503 })
      return Response.json(url.pathname.endsWith('scoreboard') ? { events: [espnOnly] } : dashedSummary)
    })
    const response = await createLiveHandler({ now: () => now })(new Request(`http://local/api/live/${date}`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.games[0].source).toBe('espn')
    expect(body.games[0].home.players[0][13]).toBeNull()
  })
})

it('preserves ESPN completion as a hint without certifying an NBA final', async () => {
  const completed=structuredClone(event)
  completed.status={period:4,displayClock:'0:00',type:{state:'post',completed:true} as typeof event.status.type}
  vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(input instanceof Request?input.url:input)
    if(url.hostname==='cdn.nba.com')return Response.json({}, {status:503})
    return Response.json(url.pathname.endsWith('scoreboard')?{events:[completed]}:summary(completed))
  })
  const response=await createLiveHandler({now:()=>now})(new Request(`http://local/api/live/${date}`))
  const body=await response.json()
  expect(body.games[0]).toMatchObject({status:'InProgress',completionPending:true})
})

it('keeps explicit ESPN DNP rows as zero while missing players stay absent', async () => {
  const data=summary()
  data.boxscore.players[0].statistics[0].athletes.push({athlete:{id:'99',displayName:'DNP'},didNotPlay:true,stats:[]})
  vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(input instanceof Request?input.url:input)
    if(url.hostname==='cdn.nba.com')return Response.json({}, {status:503})
    return Response.json(url.pathname.endsWith('scoreboard')?{events:[event]}:data)
  })
  const response=await createLiveHandler({now:()=>now})(new Request(`http://local/api/live/${date}`))
  const body=await response.json()
  expect(body.games[0].home.players.find((row:unknown[])=>row[0]==='99')).toEqual(['99',0,0,0,0,0,0,0,0,0,0,0,0,0,1])
  expect(body.games[0].home.players.some((row:unknown[])=>row[0]==='98')).toBe(false)
})

it('rejects duplicate dates, redirects aliases and bounds sequential origin refresh by date', async () => {
  let clock=now
  const source=vi.fn(async()=>({version:1 as const,mode:'public' as const,date,capturedAt:clock,games:[]}))
  const handler=createLiveHandler({now:()=>clock,source})
  expect((await handler(new Request(`http://local/api/live/${date}?date=${date}&date=nonce`))).status).toBe(400)
  expect((await handler(new Request(`http://local/api/live/${date}?date=${date}`))).status).toBe(200)
  const alias=await handler(new Request(`http://local/api/live/2000-01-01?date=${date}`))
  expect(alias.status).toBe(308)
  expect(alias.headers.get('location')).toBe(`/api/live/${date}`)
  for(let index=0;index<5;index++)expect((await handler(new Request(`http://local/api/live/${date}`))).status).toBe(200)
  expect(source).toHaveBeenCalledTimes(1)
  clock+=20000
  await handler(new Request(`http://local/api/live/${date}`))
  expect(source).toHaveBeenCalledTimes(2)
})

it('does not publish completion without a usable box',async()=>{
  const completed=structuredClone(event)
  completed.status={period:4,displayClock:'0:00',type:{state:'post',completed:true} as typeof event.status.type}
  vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(input instanceof Request?input.url:input)
    if(url.hostname==='site.api.espn.com' && url.pathname.endsWith('scoreboard'))return Response.json({events:[completed]})
    return Response.json({}, {status:503})
  })
  const response=await createLiveHandler({now:()=>now})(new Request(`http://local/api/live/${date}`))
  expect(response.status).toBe(503)
})

it('isolates a malformed NBA catalogue row from a healthy game',async()=>{
  vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(input instanceof Request?input.url:input)
    if(url.hostname==='site.api.espn.com')return Response.json({events:[]})
    return Response.json(url.pathname.includes('scoreboard')
      ? {meta:{time:new Date(now).toISOString()},scoreboard:{games:[{gameId:'0022600999',gameStatus:1},box]}}
      : {meta:{time:new Date(now).toISOString()},game:box})
  })
  const response=await createLiveHandler({now:()=>now})(new Request(`http://local/api/live/${date}`))
  expect(response.status).toBe(200)
  expect((await response.json()).games.map((game:{id:string})=>game.id)).toEqual([box.gameId])
})

it('does not publish empty progress that can outrank a recovered final',async()=>{
  let recovered=false,clock=now
  vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(input instanceof Request?input.url:input)
    if(url.hostname==='site.api.espn.com')return Response.json(url.pathname.endsWith('scoreboard')?{events:[event]}:{},{status:url.pathname.endsWith('scoreboard')?200:503})
    if(url.pathname.includes('scoreboard'))return Response.json({meta:{time:new Date(now-10000).toISOString()},scoreboard:{games:[box]}})
    return recovered ? Response.json({meta:{time:new Date(now-10000).toISOString()},game:{...box,gameStatus:3}}) : Response.json({}, {status:503})
  })
  const handler=createLiveHandler({now:()=>clock})
  expect((await handler(new Request(`http://local/api/live/${date}`))).status).toBe(503)
  recovered=true;clock+=31000
  const response=await handler(new Request(`http://local/api/live/${date}`))
  expect(response.status).toBe(200)
  expect((await response.json()).games[0]).toMatchObject({status:'Final',updatedAt:now-10000})
})

it('uses the reviewed canonical NBA identity for the known provider alias',async()=>{
  const aliased=structuredClone(box)
  aliased.homeTeam.players[0].personId=196295686
  const result=await sourceSelection(structuredClone(event),now,aliased)
  expect(result.body.games[0].home.players[0][0]).toBe('1641794')
})

it.each([false,true])('rejects scheduled NBA boxes and tries the fallback (available=%s)',async available=>{
  const scheduled=structuredClone(box)
  scheduled.gameStatus=1
  scheduled.gameClock='PT12M00S'
  for(const team of [scheduled.homeTeam,scheduled.awayTeam]) {
    team.score=0
    for(const player of team.players)player.statistics={...Object.fromEntries(Object.keys(stats).map(key=>[key,0])),minutes:'PT0M00S'} as typeof stats
  }
  const calls:string[]=[]
  vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(input instanceof Request?input.url:input)
    calls.push(url.pathname)
    if(url.hostname==='site.api.espn.com')return available
      ? Response.json(url.pathname.endsWith('scoreboard')?{events:[event]}:summary())
      : Response.json({},{status:503})
    return Response.json(url.pathname.includes('scoreboard')
      ? {meta:{time:new Date(now).toISOString()},scoreboard:{games:[box]}}
      : {meta:{time:new Date(now).toISOString()},game:scheduled})
  })
  const response=await createLiveHandler({now:()=>now})(new Request(`http://local/api/live/${date}`))
  expect(response.status).toBe(available?200:503)
  if(available) {
    expect((await response.json()).games[0]).toMatchObject({source:'espn',status:'InProgress'})
    expect(calls.some(path=>path.endsWith('/summary'))).toBe(true)
  }
})

it('retains the last valid in-progress ESPN snapshot for one game during a transient score-vs-player-sum mismatch in a multi-game slate and expires after 120s',async()=>{
  let clock=now
  let mismatch=false
  const secondEventBase={
    id:'4002',date:'2026-10-31T23:00:00Z',season:{type:2,year:2027},
    status:{period:1,displayClock:'6:00',type:{state:'in'}},competitions:[{date:'2026-10-31T23:00:00Z',
      status:{period:1,displayClock:'6:00',type:{state:'in'}},competitors:[
        {homeAway:'home',score:'8',team:{abbreviation:'LAL'}},{homeAway:'away',score:'6',team:{abbreviation:'GSW'}}]}]
  }
  const secondSummary=(source: typeof secondEventBase)=>{
    const homePts=mismatch?'6':source.competitions[0].competitors[0].score
    const awayPts=source.competitions[0].competitors[1].score
    return {header:{id:source.id,season:source.season,competitions:[{...source.competitions[0],status:source.status}]},
      meta:{lastUpdatedAt:new Date(clock).toISOString()},boxscore:{players:[['LAL',homePts],['GSW',awayPts]].map(([team,pts],index)=>({team:{abbreviation:team},statistics:[{
        names:['PTS','REB','AST','STL','BLK','TO','PF','OREB','DREB','+/-','FG','3PT','FT','MIN'],athletes:[{
          athlete:{id:String(40+index),displayName:'Player'},didNotPlay:false,stats:[pts,'1','1','0','0','0','0','0','1','0','2-4','1-2','0-0','5:00'],
        }]}]}))} }
  }
  vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(input instanceof Request?input.url:input)
    if(url.hostname==='cdn.nba.com')return Response.json({},{status:403})
    const first=structuredClone(event)
    const second=structuredClone(secondEventBase)
    if(mismatch)second.competitions[0].competitors[0].score='10'
    if(url.pathname.endsWith('scoreboard'))return Response.json({events:[first,second]})
    if(url.searchParams.get('event')===second.id)return Response.json(secondSummary(second))
    return Response.json({...summary(first),meta:{lastUpdatedAt:new Date(clock).toISOString()}})
  })
  const handler=createLiveHandler({now:()=>clock})
  const firstRes=await handler(new Request(`http://local/api/live/${date}`))
  expect(firstRes.status).toBe(200)
  const firstBody=await firstRes.json()
  expect(firstBody.games).toHaveLength(2)
  expect(firstBody.unavailable).toBeUndefined()

  mismatch=true
  clock+=20000
  const secondRes=await handler(new Request(`http://local/api/live/${date}`))
  expect(secondRes.status).toBe(200)
  const secondBody=await secondRes.json()
  expect(secondBody.games).toHaveLength(2)
  expect(secondBody.unavailable).toBeUndefined()
  expect(secondBody.games.find((g:{id:string})=>g.id==='espn:4002').home.score).toBe(8)

  const saved = {
    selectedDate: date, liveStats: {}, matchup: { id: 'm', myMemberId: 'a', opponentMemberId: 'b' },
    todaysGames: [
      { id: 'ok', nba_game_id: '0021', game_date: date, home_team: 'BOS', away_team: 'NYK', status: 'InProgress' },
      { id: 'missing', nba_game_id: '0022', game_date: date, home_team: 'LAL', away_team: 'GSW', status: 'InProgress' },
    ],
    liveBasis: [{ id: 'm', homeMemberId: 'a', awayMemberId: 'b', homePoints: 0, awayPoints: 0, finalized: false,
      players: [
        { playerId: 'one', memberId: 'a', team: 'BOS', espnId: '20', gameId: '0021', savedAt: 0, savedPoints: 0, starter: true },
        { playerId: 'two', memberId: 'a', team: 'LAL', espnId: '40', gameId: '0022', savedAt: 0, savedPoints: 0, starter: true },
      ] }],
  } as unknown as Parameters<typeof liveScoreView>[0]
  clock += 80000
  const cached: LiveSnapshot = await (await handler(new Request(`http://local/api/live/${date}`))).json()
  const poll = keepNewestGames(keepNewestGames(firstBody, secondBody), cached)
  const held = liveScoreView(saved, poll, { points: 1 }, clock)
  expect(held.matchup?.myPoints).toBe(13)
  expect(held.verifiedClocks.has('missing')).toBe(true)

  clock += 40000
  const expiredRes=await handler(new Request(`http://local/api/live/${date}`))
  expect(expiredRes.status).toBe(200)
  const expiredBody=await expiredRes.json()
  expect(expiredBody.games).toHaveLength(1)
  expect(expiredBody.unavailable).toEqual(['espn:4002'])
  const merged = keepNewestGames(poll, expiredBody)
  const view = liveScoreView(saved, merged, { points: 1 }, clock)
  expect.soft(merged?.games.find(game => game.id === 'espn:4002')?.observedAt).toBe(now)
  expect.soft([...view.verifiedClocks]).toEqual(['ok'])
  expect.soft(view.matchup?.myPoints).toBe(5)
  expect(view.liveStats.two).toBeUndefined()
  expect(view.liveStats.one.points).toBe(5)
  expect(view.delayed).toBe(true)
})

it('stops re-fetching settled completion-pending ESPN summaries after 30 minutes of unchanged scoreboard state until NBA recovers',async()=>{
  let clock=now
  let nbaAvailable=false
  const postEvent=structuredClone(event)
  postEvent.status=postEvent.competitions[0].status={period:4,displayClock:'0:00',type:{state:'post',completed:true,detail:'Final'}} as typeof postEvent.status
  const settledAt=new Date(now).toISOString()
  let espnSummaries=0
  let nbaBoards=0
  vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(input instanceof Request?input.url:input)
    if(url.hostname==='cdn.nba.com'){
      if(url.pathname.includes('scoreboard')){
        nbaBoards++
        if(!nbaAvailable)return Response.json({},{status:403})
        const finalBox={...structuredClone(box),gameStatus:3,gameStatusText:'Final',gameClock:'',period:4}
        return Response.json({meta:{time:new Date(clock).toISOString()},scoreboard:{games:[finalBox]}})
      }
      const finalBox={...structuredClone(box),gameStatus:3,gameStatusText:'Final',gameClock:'',period:4}
      return Response.json({meta:{time:new Date(clock).toISOString()},game:finalBox})
    }
    if(url.pathname.endsWith('scoreboard'))return Response.json({events:[postEvent]})
    espnSummaries++
    return Response.json({...summary(postEvent),meta:{lastUpdatedAt:settledAt}})
  })
  const handler=createLiveHandler({now:()=>clock})
  const read=async(step:number)=>{ clock+=step; return (await handler(new Request(`http://local/api/live/${date}`))).json() }

  expect((await read(0)).games[0].completionPending).toBe(true)
  expect(espnSummaries).toBe(1)
  expect(nbaBoards).toBe(1)

  await read(30000)
  expect(nbaBoards).toBe(1)

  await read(100000)
  expect(nbaBoards).toBe(2)

  clock=now+31*60*1000
  await read(0)
  expect(espnSummaries).toBe(1)

  await read(10*60*1000)
  expect(espnSummaries).toBe(1)

  nbaAvailable=true
  await read(125000)
  const promoted=await read(25000)
  expect(promoted.games[0]).toMatchObject({source:'nba',status:'Final'})
})

it('retains a valid completion-pending snapshot when a post-game ESPN re-check transiently fails',async()=>{
  let clock=now
  let failSummary=false
  const postEvent=structuredClone(event)
  postEvent.status=postEvent.competitions[0].status={period:4,displayClock:'0:00',type:{state:'post',completed:true,detail:'Final'}} as typeof postEvent.status
  vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(input instanceof Request?input.url:input)
    if(url.hostname==='cdn.nba.com')return Response.json({},{status:403})
    if(url.pathname.endsWith('scoreboard'))return Response.json({events:[postEvent]})
    if(failSummary)return Response.json({},{status:503})
    return Response.json({...summary(postEvent),meta:{lastUpdatedAt:new Date(clock).toISOString()}})
  })
  const handler=createLiveHandler({now:()=>clock})
  const first=await(await handler(new Request(`http://local/api/live/${date}`))).json()
  expect(first.games[0].completionPending).toBe(true)
  expect(first.unavailable).toBeUndefined()

  failSummary=true
  clock+=305000
  const second=await(await handler(new Request(`http://local/api/live/${date}`))).json()
  expect(second.games).toHaveLength(1)
  expect(second.games[0].completionPending).toBe(true)
  expect(second.unavailable).toBeUndefined()
})
