import { strict as assert } from 'node:assert'

const USER = '22222222-2222-4222-8222-222222222222'
const MEMBER = '33333333-3333-4333-8333-333333333333'
const DRAFT = '44444444-4444-4444-8444-444444444444'
const PLAYER = '55555555-5555-4555-8555-555555555555'
const LEAGUE = '66666666-6666-4666-8666-666666666666'
const ON_THE_CLOCK = '88888888-8888-4888-8888-888888888888'
let role: string | null = 'manager'
let activated = false
let expiredPick: { status: number; body: unknown } = { status: 200, body: [] }
const requests: string[] = []
const rpcCalls: { name: string; body: Record<string, unknown> }[] = []
const server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, async req => {
  const url = new URL(req.url)
  requests.push(`${url.pathname}?${url.searchParams}`)
  const select = url.searchParams.get('select')
  let data: unknown = []
  if (url.pathname === '/auth/v1/user') data = { id: USER, aud: 'authenticated', role: 'authenticated' }
  if (url.pathname === '/rest/v1/drafts') data = { id: DRAFT, league_id: LEAGUE }
  if (url.pathname === '/rest/v1/league_members') {
    data = url.searchParams.has('role') ? role === 'commissioner' ? [{ league_id: LEAGUE }] : []
      : role ? { id: MEMBER, league_id: LEAGUE, user_id: USER, role } : null
  }
  if (url.pathname === '/rest/v1/leagues') data = { roster_size: 20, taxi_slots: 2 }
  if (url.pathname === '/rest/v1/players') data = { display_name: 'Rookie' }
  if (url.pathname === '/rest/v1/snake_draft_picks') data = { id: 'pick', member_id: ON_THE_CLOCK }
  if (url.pathname.startsWith('/rest/v1/rpc/')) {
    const name = url.pathname.split('/').at(-1)!
    const body = await req.json() as Record<string, unknown>
    rpcCalls.push({ name, body })
    if (name === 'process_expired_snake_pick_atomic') return Response.json(expiredPick.body, { status: expiredPick.status })
    if (name === 'activate_rookie_draft_league_for_user_atomic') { activated = true; data = true }
    else data = {
      pick: { id: 'pick', overall_pick: 1, round: 1, pick_in_round: 1, member_id: MEMBER, draft_pick_id: null },
      player_id: PLAYER, remaining: 0, league_id: LEAGUE, league_season_id: 'season', is_mock: false,
    }
  }
  return Response.json(data, { headers: select === 'id' && url.pathname === '/rest/v1/roster_players' ? { 'content-range': '0-0/0' } : {} })
})
Deno.env.set('SUPABASE_URL', `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`)
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'sb_secret_test')
Deno.env.set('WEB_PUSH_VAPID_PUBLIC_KEY', '')
const { handleDraftRoute } = await import('./draft.ts')

async function action(name: string, extra: Record<string, unknown> = {}) {
  requests.length = 0
  rpcCalls.length = 0
  const path = `/draft/${DRAFT}/${name}`
  return await handleDraftRoute(new Request(`http://localhost${path}`, {
    method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
    body: JSON.stringify({ memberId: MEMBER, playerId: PLAYER, userId: 'forged', ...extra }),
  }), path)
}

Deno.test('an ordinary league manager can trigger readiness-gated activation using their authenticated identity', async () => {
  role = 'manager'
  activated = false
  const response = await action('activate-rookie-league')
  assert.equal(response?.status, 200)
  assert.equal(activated, true)
  assert.deepEqual(rpcCalls, [{ name: 'activate_rookie_draft_league_for_user_atomic', body: { p_draft_id: DRAFT, p_user_id: USER } }])
})

Deno.test('an outsider cannot trigger rookie activation', async () => {
  role = null
  await assert.rejects(action('activate-rookie-league'), /Draft not found/)
  assert.equal(rpcCalls.length, 0)
})

Deno.test('manual and self auto-picks return without reading notification recipients or player names', async () => {
  role = 'manager'
  for (const name of ['snake-pick', 'auto-pick']) {
    const response = await action(name)
    assert.equal(response?.status, 200)
    assert.equal(requests.some(path => path.startsWith('/rest/v1/players')), false)
    assert.equal(requests.some(path => path.includes('select=user_id')), false)
    assert.equal(requests.some(path => path.includes('notification_preferences')), false)
  }
})

Deno.test('a rookie selection sends placement, drops and the expected pick in one database call', async () => {
  role = 'manager'
  const drop = '77777777-7777-4777-8777-777777777777'
  const response = await action('rookie-selection', { destination: 'active', dropRosterPlayerIds: [drop], expectedOverallPick: 3 })
  assert.equal(response?.status, 200)
  assert.deepEqual(rpcCalls, [{
    name: 'make_rookie_selection_atomic',
    body: {
      p_draft_id: DRAFT, p_member_id: MEMBER, p_player_id: PLAYER, p_destination: 'active',
      p_drop_roster_player_ids: [drop], p_expected_overall_pick: 3,
    },
  }])
  const body = await response!.json()
  assert.equal(body.destination, 'active')
  assert.equal(body.newPlayerId, PLAYER)
})

Deno.test('a rookie selection needs a placement and the manager\'s own team', async () => {
  role = 'manager'
  await assert.rejects(action('rookie-selection', { destination: 'bench' }), /destination must be active, taxi, or drop/)
  await assert.rejects(action('rookie-selection', {}), /destination must be active, taxi, or drop/)
  role = null
  await assert.rejects(action('rookie-selection', { destination: 'taxi' }))
  assert.equal(rpcCalls.length, 0)
  role = 'manager'
})

// A missed clock must not wait for the manager on the clock to have the room open (PANC-36): any manager in the
// league reports it, and the database decides whether the deadline has passed.
Deno.test('a manager who is not on the clock settles a missed rookie clock', async () => {
  role = 'manager'
  expiredPick = { status: 200, body: [{ pick_id: 'pick', draft_id: DRAFT, member_id: ON_THE_CLOCK, player_id: null, picked: false, error_code: null, error_message: null }] }
  const response = await action('process-expired-pick')
  assert.equal(response?.status, 200)
  assert.deepEqual(await response!.json(), { ok: true, processed: true, pickId: 'pick', memberId: ON_THE_CLOCK, playerId: null, picked: false })
  assert.deepEqual(rpcCalls, [{ name: 'process_expired_snake_pick_atomic', body: { p_draft_id: DRAFT } }])
})

Deno.test('someone outside the league cannot settle its rookie clock', async () => {
  role = null
  await assert.rejects(action('process-expired-pick'), /Draft not found/)
  assert.equal(rpcCalls.length, 0)
  role = 'manager'
})

// Every open room reports the same zero, so the reports that wait behind the first one's lock are not failures.
Deno.test('a report that waits behind another one for the draft lock reads as not yet settled', async () => {
  role = 'manager'
  expiredPick = { status: 500, body: { code: '55P03', message: 'canceling statement due to lock timeout', details: null, hint: null } }
  const response = await action('process-expired-pick')
  assert.equal(response?.status, 200)
  assert.deepEqual(await response!.json(), { ok: true, processed: false, picked: false })
})

Deno.test({ name: 'draft test server closes', sanitizeOps: false, sanitizeResources: false, fn: () => server.shutdown() })
