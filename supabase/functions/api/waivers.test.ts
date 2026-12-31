import { strict as assert } from 'node:assert'

const user = '10000000-0000-4000-8000-000000000001'
const member = '10000000-0000-4000-8000-000000000002'
const claim = '10000000-0000-4000-8000-000000000003'
const rpcPaths: string[] = []
const calls: Record<string, unknown>[] = []
const backend = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, async request => {
  const path = new URL(request.url).pathname
  if (path === '/auth/v1/user') return Response.json({ id: user })
  if (path === '/rest/v1/league_members') return Response.json({ id: member, user_id: user })
  if (path === '/rest/v1/rpc/trade_roster_hold_check') {
    calls.push(await request.json())
    return Response.json([{ tradeId: claim, holderTeamName: 'E2E Team 1', partnerTeamNames: ['E2E Team 2'], canWithdraw: true, message: 'Your accepted trade with E2E Team 2 needs this roster spot. Add a drop or withdraw your acceptance.' }])
  }
  rpcPaths.push(path)
  assert.ok(path === '/rest/v1/rpc/edit_waiver_bid_atomic' || path === '/rest/v1/rpc/edit_waiver_claim_atomic' || path === '/rest/v1/rpc/create_waiver_claim_atomic')
  calls.push(await request.json())
  return new Response(null, { status: 204 })
})
Deno.env.set('SUPABASE_URL', `http://127.0.0.1:${(backend.addr as Deno.NetAddr).port}`)
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'sb_secret_test')
const { handleWaiverRoute } = await import('./waivers.ts')

Deno.test('only inline bids use the bid RPC, including queued edits from the old row', async () => {
  const submit = async (action: string, fields: Record<string, unknown>) => {
    const path = `/waivers/claims/${claim}/${action}`
    const response = await handleWaiverRoute(new Request(`http://localhost${path}`, {
      method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
      body: JSON.stringify({ memberId: member, ...fields }),
    }), path)
    assert.equal(response?.status, 200)
    return [rpcPaths.at(-1), calls.at(-1)]
  }
  const drop = '10000000-0000-4000-8000-000000000004'
  const common = { p_claim_id: claim, p_member_id: member, p_user_id: user, p_bid_amount: 7 }
  const bid = '/rest/v1/rpc/edit_waiver_bid_atomic'
  const edit = '/rest/v1/rpc/edit_waiver_claim_atomic'
  for (const dropPlayerId of [drop, null]) {
    const oldRow = { dropPlayerId, bidAmount: 7, claimOrder: null }
    const selected = dropPlayerId ? { p_drop_player_id: dropPlayerId } : {}
    assert.deepEqual(await submit('edit', { ...oldRow, toIr: false, toTaxi: false }),
      [edit, { ...common, ...selected, p_to_ir: false, p_to_taxi: false }])
    assert.deepEqual(await submit('edit', { ...oldRow, claimOrder: 2 }), [edit, { ...common, ...selected, p_claim_order: 2 }])
    assert.deepEqual(await submit('edit', { dropPlayerId, bidAmount: 7 }), [edit, { ...common, ...selected }])
    assert.deepEqual(await submit('edit', oldRow), [bid, { ...common, p_legacy_edit: true,
      ...(dropPlayerId ? { p_legacy_drop_player_id: dropPlayerId } : {}) }])
  }
  assert.deepEqual(await submit('bid', { bidAmount: 7 }), [bid, common])
  assert.deepEqual(await submit('bid', { bidAmount: 0 }), [bid, { ...common, p_bid_amount: 0 }])
  for (const bidAmount of [undefined, null, -1, 1.5]) {
    await assert.rejects(submit('bid', { bidAmount }), /bidAmount/)
  }
})

Deno.test('waiver edits omit an unchanged IR choice and preserve explicit false and true', async () => {
  for (const value of [undefined, false, true]) {
    const path = `/waivers/claims/${claim}/edit`
    const response = await handleWaiverRoute(new Request(`http://localhost${path}`, {
      method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
      body: JSON.stringify({ memberId: member, toIr: value }),
    }), path)
    assert.equal(response?.status, 200)
    assert.deepEqual(calls.at(-1), {
      p_claim_id: claim, p_member_id: member, p_user_id: user, p_bid_amount: 0,
      ...(value === undefined ? {} : { p_to_ir: value }),
    })
  }
})

Deno.test('waiver edits keep an omitted taxi choice and forward explicit choices', async () => {
  for (const value of [undefined, false, true]) {
    const path = `/waivers/claims/${claim}/edit`
    const response = await handleWaiverRoute(new Request(`http://localhost${path}`, {
      method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
      body: JSON.stringify({ memberId: member, toTaxi: value }),
    }), path)
    assert.equal(response?.status, 200)
    assert.deepEqual(calls.at(-1), {
      p_claim_id: claim, p_member_id: member, p_user_id: user, p_bid_amount: 0,
      ...(value === undefined ? {} : { p_to_taxi: value }),
    })
  }
})

Deno.test('waiver creation forwards the taxi destination and the default IR choice', async () => {
  const path = '/waivers/claims'
  const response = await handleWaiverRoute(new Request(`http://localhost${path}`, {
    method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
    body: JSON.stringify({ memberId: member, leagueId: claim, playerId: user, toTaxi: true }),
  }), path)
  assert.equal(response?.status, 200)
  assert.deepEqual(calls.at(-1), { p_member_id: member, p_league_id: claim, p_player_id: user,
    p_user_id: user, p_bid_amount: 0, p_to_ir: false, p_to_taxi: true })
})

Deno.test('roster hold check forwards the prospective add and returns conflicts', async () => {
  const path = '/waivers/roster-hold-check'
  const response = await handleWaiverRoute(new Request(`http://localhost${path}`, {
    method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
    body: JSON.stringify({ memberId: member, addPlayerId: user, dropPlayerIds: [claim], toIr: false, toTaxi: true }),
  }), path)
  assert.equal(response?.status, 200)
  assert.deepEqual(calls.at(-1), {
    p_member_id: member, p_user_id: user, p_add_player_id: user,
    p_drop_player_ids: [claim], p_to_ir: false, p_to_taxi: true,
  })
  const body = await response!.json() as { conflicts: { tradeId: string; canWithdraw: boolean }[] }
  assert.equal(body.conflicts.length, 1)
  assert.equal(body.conflicts[0].tradeId, claim)
  assert.equal(body.conflicts[0].canWithdraw, true)
})

Deno.test({ name: 'close waiver test server', sanitizeOps: false, sanitizeResources: false, fn: () => backend.shutdown() })
