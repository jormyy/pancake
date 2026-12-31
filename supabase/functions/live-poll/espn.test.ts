import assert from 'node:assert/strict'

Deno.env.set('ESPN_LIVE_BASE_URL', 'http://espn.invalid')
const { EspnLiveSource, espnGame, parseEspnSummary } = await import('./espn.ts')
const raw = JSON.parse(await Deno.readTextFile('tests/fixtures/live-espn/2026-10-30T01-00-49.445Z-scoreboard.json')).payload
const event = raw.events[0]
const summary = JSON.parse(await Deno.readTextFile('tests/fixtures/live-espn/2026-10-30T01-00-49.554Z-summary-401909893.json')).payload

Deno.test('ESPN scoreboard errors back off for 20, 40 and 80 seconds then reset after success', async () => {
  let now = 0, calls = 0, healthy = false
  const source = new EspnLiveSource(() => now)
  const original = globalThis.fetch
  globalThis.fetch = async () => { calls++; return healthy ? Response.json(raw) : Response.json({}, { status: 503 }) }
  try {
    await assert.rejects(() => source.scoreboard(['2026-10-29']), /503/)
    for (const [retryAt, count] of [[20_000, 2], [60_000, 3], [140_000, 4]]) {
      now = retryAt - 1
      await assert.rejects(() => source.scoreboard(['2026-10-29']), /backoff/)
      assert.equal(calls, count - 1)
      now = retryAt
      await assert.rejects(() => source.scoreboard(['2026-10-29']), /503/)
      assert.equal(calls, count)
    }
    healthy = true
    now = 260_000
    assert.equal((await source.scoreboard(['2026-10-29'])).length, raw.events.length)
    assert.equal((await source.scoreboard(['2026-10-29'])).length, raw.events.length)
    assert.equal(calls, 6)
  } finally { globalThis.fetch = original }
})

Deno.test('a denied scoreboard request waits the full provider cooldown, then recovers', async () => {
  let now = 0, calls = 0
  const source = new EspnLiveSource(() => now)
  const original = globalThis.fetch
  globalThis.fetch = async () => ++calls === 1 ? Response.json({}, { status: 403 }) : Response.json(raw)
  try {
    await assert.rejects(() => source.scoreboard(['2026-10-29']), /403/)
    now = 119_999
    await assert.rejects(() => source.scoreboard(['2026-10-29']), /backoff/)
    assert.equal(calls, 1)
    now++
    assert.equal((await source.scoreboard(['2026-10-29'])).length, raw.events.length)
    assert.equal(calls, 2)
  } finally { globalThis.fetch = original }
})

Deno.test('an inconsistent summary backs off only its own game', async () => {
  let now = Date.parse('2026-10-30T01:00:50Z'), calls = 0
  const source = new EspnLiveSource(() => now)
  const original = globalThis.fetch
  globalThis.fetch = async input => {
    calls++
    const url = new URL(input instanceof Request ? input.url : input)
    return Response.json(url.pathname === '/summary' ? {} : raw)
  }
  try {
    await assert.rejects(() => source.summary(event))
    await assert.rejects(() => source.summary(event), /backoff/)
    assert.equal(calls, 1)
    await source.scoreboard(['2026-10-29'])
    assert.equal(calls, 2)
    now += 20_000
    await assert.rejects(() => source.summary(event))
    now += 20_000
    await assert.rejects(() => source.summary(event), error => !String(error).includes('backoff'))
    assert.equal(calls, 4)
  } finally { globalThis.fetch = original }
})

Deno.test('one bounded attempt times out and enters backoff', async () => {
  const source = new EspnLiveSource(() => Date.parse('2026-10-30T01:00:50Z'), 25)
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = (_input, init) => new Promise((_resolve, reject) => {
    calls++
    const signal = (init as { signal?: AbortSignal } | undefined)?.signal
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  try {
    await assert.rejects(() => source.summary(event), /timeout|timed out/i)
    await assert.rejects(() => source.summary(event), /backoff/)
    assert.equal(calls, 1)
  } finally { globalThis.fetch = original }
})

Deno.test('future timestamps and duplicate scoreboard identities are rejected', async () => {
  const original = globalThis.fetch
  const source = new EspnLiveSource(() => Date.parse('2026-10-30T00:00:00Z'))
  globalThis.fetch = async input => Response.json(new URL(String(input)).pathname === '/summary' ? summary : { events: [...raw.events, ...raw.events] })
  try {
    await assert.rejects(() => source.summary(event), /future/)
    await assert.rejects(() => source.scoreboard(['2026-10-29']), /duplicate/)
  } finally { globalThis.fetch = original }
})

Deno.test('the request budget also bounds a response body that stalls after headers', async () => {
  const original = globalThis.fetch
  let close: (() => void) | undefined
  const server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"events":'))
      close = () => { try { controller.close() } catch {} }
    },
  }), { headers: { 'content-type': 'application/json' } }))
  const address = server.addr as Deno.NetAddr
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    assert.equal(url.hostname, 'espn.invalid')
    return original(`http://127.0.0.1:${address.port}${url.pathname}${url.search}`, init)
  }
  try {
    const source = new EspnLiveSource(() => Date.parse('2026-10-30T01:00:50Z'), 30)
    await assert.rejects(() => source.scoreboard(['2026-10-29']))
    await assert.rejects(() => source.scoreboard(['2026-10-29']), /backoff/)
  } finally {
    close?.()
    globalThis.fetch = original
    await server.shutdown()
  }
})

Deno.test('a malformed ESPN event cannot discard another healthy game',async()=>{
  const original=globalThis.fetch
  globalThis.fetch=async()=>Response.json({events:[raw.events[0],{id:'broken'}]})
  try {assert.deepEqual((await new EspnLiveSource().scoreboard(['2026-10-29'])).map(row=>row.id),[raw.events[0].id])}
  finally{globalThis.fetch=original}
})

Deno.test('malformed ESPN competitors and duplicate identities stay isolated from healthy games',async()=>{
  const original=globalThis.fetch
  const broken=structuredClone(raw.events[0]);broken.id='broken';broken.competitions[0].competitors=[null,null]
  const duplicate=structuredClone(raw.events[0]);duplicate.id='duplicate'
  globalThis.fetch=async()=>Response.json({events:[raw.events[0],broken,duplicate,duplicate]})
  try {assert.deepEqual((await new EspnLiveSource().scoreboard(['2026-10-29'])).map(row=>row.id),[raw.events[0].id])}
  finally{globalThis.fetch=original}
})

Deno.test('ESPN accepts blank displayClock at period breaks, halftime, and post-game while rejecting blank active clocks', () => {
  for (const [period, state, detail, expectedClock, expectedText] of [
    [2, 'in', 'Halftime', 'PT0M00S', 'Halftime'],
    [1, 'in', 'End of 1st', 'PT0M00S', 'End of 1st'],
    [3, 'in', 'End Q3', 'PT0M00S', 'End Q3'],
    [4, 'post', 'Final', 'PT0M00S', 'Awaiting final stats'],
  ] as const) {
    const comp = structuredClone(event.competitions[0])
    comp.status = { period, displayClock: '', type: { state, detail } }
    const parsed = espnGame(event.id, comp)
    assert.equal(parsed.gameClock, expectedClock)
    assert.equal(parsed.gameStatusText, expectedText)
  }
  for (const [period, detail] of [
    [2, '2nd Quarter'],
    [2, 'End of 1st'],
    [3, 'Halftime'],
    [0, 'Halftime'],
    [1, 'End of timeout'],
  ] as const) {
    const invalidBlank = structuredClone(event.competitions[0])
    invalidBlank.status = { period, displayClock: '', type: { state: 'in', detail } }
    assert.throws(() => espnGame(event.id, invalidBlank), /invalid clock/)
  }

  const postEvent = structuredClone(event)
  postEvent.status = { period: 4, displayClock: '', type: { state: 'post', completed: true, detail: 'Final' } }
  postEvent.competitions[0].status = postEvent.status
  const postSummary = structuredClone(summary)
  postSummary.header.competitions[0].status = { period: 0, displayClock: '', type: { state: 'post', completed: true, detail: 'Final' } }
  const parsedPost = parseEspnSummary(postSummary, postEvent)
  assert.equal(parsedPost.game.period, 4)
  assert.equal(parsedPost.game.gameClock, 'PT0M00S')
  assert.equal(parsedPost.game.gameStatusText, 'Awaiting final stats')
})

Deno.test('ESPN keeps placeholder dash minutes nullable for active athletes while rejecting non-placeholder invalid MIN', () => {
  for (const placeholder of ['-', '--']) {
    const dashed = structuredClone(summary)
    const group = dashed.boxscore.players[0].statistics.find((g: { names: string[] }) => g.names.includes('MIN'))
    const minIdx = group.names.indexOf('MIN')
    const activeRow = group.athletes.find((a: { didNotPlay?: boolean }) => !a.didNotPlay)
    activeRow.stats[minIdx] = placeholder
    const parsed = parseEspnSummary(dashed, event)
    const parsedPlayer = parsed.players.find(p => p.espnId === activeRow.athlete.id)!
    assert.equal(parsedPlayer.player.played, 1)
    assert.equal(parsedPlayer.player.statistics.minutes, '')
  }
  const invalid = structuredClone(summary)
  const group = invalid.boxscore.players[0].statistics.find((g: { names: string[] }) => g.names.includes('MIN'))
  const minIdx = group.names.indexOf('MIN')
  const activeRow = group.athletes.find((a: { didNotPlay?: boolean }) => !a.didNotPlay)
  activeRow.stats[minIdx] = 'bad'
  assert.throws(() => parseEspnSummary(invalid, event), /invalid MIN/)
})
