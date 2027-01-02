import { strict as assert } from 'node:assert'

const MEMBER_A = '00000000-0000-4000-8000-00000000000a'
const MEMBER_B = '00000000-0000-4000-8000-00000000000b'
const GAME_DATE = '2101-01-03'
const playerId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const owners = new Map<string, string>()
for (let n = 1; n <= 451; n += 1) owners.set(playerId(n), n <= 300 ? MEMBER_A : MEMBER_B)

const statListSizes: number[] = []
const statPlayers = new Set<string>()

const inList = (url: URL, key: string) =>
  (url.searchParams.get(key) ?? '').replace(/^in\.\(/, '').replace(/\)$/, '').split(',').filter(Boolean)

const traded = { player_id: playerId(452), players: { position: 'PG', eligible_positions: ['PG'] } }
const draftedAt = '2101-01-01T12:00:00Z'
const tradedAt = '2101-01-04T12:00:00Z'
const history = [
  { ...traded, id: '1', member_id: MEMBER_A, transaction_type: 'draft_won', occurred_at: draftedAt },
  { ...traded, id: '2', member_id: MEMBER_A, transaction_type: 'trade_out', occurred_at: tradedAt },
  { ...traded, id: '3', member_id: MEMBER_B, transaction_type: 'trade_in', occurred_at: tradedAt },
]

const postgrest = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, (req) => {
  const url = new URL(req.url)
  if (req.url.length > 16_384) return new Response(null, { status: 431 })

  let body: unknown = []
  if (url.pathname === '/rest/v1/lineup_slot_templates') {
    body = [{ slot_type: 'UTIL', slot_count: 1 }]
  } else if (url.searchParams.get('league_season_id') === 'eq.trade') {
    if (url.pathname === '/rest/v1/roster_players') {
      // A transfer made before the timestamp repair still carries the sender's draft date.
      body = [{ ...traded, member_id: MEMBER_B, acquired_at: draftedAt, is_on_ir: false, is_on_taxi: false }]
    } else if (url.pathname === '/rest/v1/roster_transactions') {
      const alternatives = url.searchParams.get('or') ?? ''
      const until = url.searchParams.get('occurred_at')?.slice(4) ?? alternatives.match(/occurred_at\.lte\.([^,)]+)/)?.[1]
      body = history.filter(row => !until || Date.parse(row.occurred_at) <= Date.parse(until)
        || alternatives.includes(`transaction_type.eq.${row.transaction_type}`))
    }
  } else if (url.pathname === '/rest/v1/roster_players') {
    const members = new Set(inList(url, 'member_id'))
    body = [...owners].filter(([, member]) => members.has(member)).map(([player, member]) => ({
      member_id: member,
      player_id: player,
      acquired_at: '2100-10-01T00:00:00Z',
      is_on_ir: false,
      is_on_taxi: false,
      players: { position: 'PG', eligible_positions: ['PG'] },
    }))
  } else if (url.pathname === '/rest/v1/player_game_stats') {
    const players = inList(url, 'player_id')
    if (players.includes(traded.player_id)) {
      const dates = url.searchParams.getAll('game_date')
      const lines = [
        { game_date: GAME_DATE, points: 17 },
        { game_date: '2101-01-05', points: 23 },
      ].filter(line => dates.every(filter => filter.startsWith('lte.')
        ? line.game_date <= filter.slice(4) : line.game_date >= filter.slice(4)))
      return Response.json(lines.map(line => ({ ...line, player_id: traded.player_id,
        nba_games: { nba_game_id: '0022100002', game_time: `${line.game_date}T23:00:00Z` } })))
    }
    statListSizes.push(players.length)
    for (const player of players) statPlayers.add(player)
    body = players.map((player) => ({
      player_id: player,
      game_date: GAME_DATE,
      points: Number(player.slice(-12)),
      nba_games: { nba_game_id: '0022100001', game_time: `${GAME_DATE}T23:00:00Z`, started_at: null },
    }))
  }
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
})

Deno.env.set('SUPABASE_URL', `http://127.0.0.1:${(postgrest.addr as Deno.NetAddr).port}`)
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'sb_secret_test')

const { calcWeekMaxPossiblePointsByMember } = await import('./scoreLineups.ts')

Deno.test('week close scores a league whose rostered players exceed one request line', async () => {
  const result = await calcWeekMaxPossiblePointsByMember(
    [MEMBER_A, MEMBER_B],
    'league',
    'season',
    2101,
    { points: 1 },
    '2101-01-01',
    '2101-01-07',
  )

  if (result.get(MEMBER_A) !== 300 || result.get(MEMBER_B) !== 451) {
    throw new Error(`unexpected max points ${JSON.stringify([...result])}`)
  }
  if (statPlayers.size !== 451) throw new Error(`stats read for ${statPlayers.size} of 451 players`)
  if (statListSizes.length < 2 || Math.max(...statListSizes) > 150) {
    throw new Error(`stat reads were not batched: ${JSON.stringify(statListSizes)}`)
  }
})

Deno.test('a traded player scores only for the team that owned him at each tip, including an earlier week replay', async () => {
  const score = async (start: string, end: string) => {
    const points = await calcWeekMaxPossiblePointsByMember([MEMBER_A, MEMBER_B], 'league', 'trade', 2101, { points: 1 }, start, end)
    return [points.get(MEMBER_A), points.get(MEMBER_B)]
  }
  const totals = {
    beforeTrade: await score('2101-01-01', GAME_DATE),
    afterTrade: await score('2101-01-04', '2101-01-07'),
    bothGames: await score('2101-01-01', '2101-01-07'),
  }
  console.log('Maximum points by [sender, recipient]', totals)
  assert.deepEqual(totals, { beforeTrade: [17, 0], afterTrade: [0, 23], bothGames: [17, 23] })
})

Deno.test('eight leagues scored together keep to eight database reads at a time', async () => {
  const nativeFetch = globalThis.fetch
  let open = 0, most = 0
  globalThis.fetch = async (input, init) => {
    most = Math.max(most, ++open)
    try {
      await new Promise(resolve => setTimeout(resolve, 2))
      return await nativeFetch(input, init)
    } finally { open-- }
  }
  try {
    const leagues = await Promise.all(Array.from({ length: 8 }, () => calcWeekMaxPossiblePointsByMember(
      [MEMBER_A, MEMBER_B], 'league', 'season', 2101, { points: 1 }, '2101-01-01', '2101-01-07')))
    for (const points of leagues) assert.deepEqual([...points], [[MEMBER_A, 300], [MEMBER_B, 451]])
    assert.equal(most, 8)
  } finally { globalThis.fetch = nativeFetch }
})

Deno.test({
  name: 'close test server',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    await postgrest.shutdown()
  },
})
