import assert from 'node:assert/strict'
import { withWorkContext } from '../_shared/workContext.ts'

type Handler = (request: Request) => Promise<Response>
type Fixture = {
  list?: (query: URLSearchParams) => Response
  manage?: (member: string) => Response
  renew?: () => void
}

const timezone = 'America/Los_Angeles'
const date = '2026-12-14'
const member = (member_id: string, league_id = 'league') => ({ league_id, league_season_id: 'season', member_id })
const timeout = () => Response.json({ code: '55P03', message: 'canceling statement due to lock timeout' }, { status: 500 })

async function run(handler: Handler, fixture: Fixture) {
  const nativeFetch = globalThis.fetch
  const nativeError = console.error
  const calls: string[] = []
  const pages: URLSearchParams[] = []
  const members: string[] = []
  const errors: unknown[][] = []
  console.error = (...args) => { errors.push(args) }
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const name = url.pathname.split('/').at(-1)!
    calls.push(name)
    if (name === 'trades' && request.method === 'GET') return Response.json([])
    if (name === 'process_waiver_batch') {
      const body = await request.json()
      if (body.p_prepared[timezone] !== date) return Response.json([{ prepare_timezone: timezone, prepare_day: date }])
      return Response.json(calls.filter(call => call === name).length === 2 ? [{ processed: true }] : [])
    }
    if (name === 'get_nightly_auto_ir_members') {
      pages.push(url.searchParams)
      return fixture.list?.(url.searchParams) ?? Response.json([member('first')])
    }
    if (name === 'auto_manage_ir_service') {
      const body = await request.json()
      members.push(body.p_member_id)
      return fixture.manage?.(body.p_member_id) ?? Response.json({ moves: [], skipped: [], notices: [] })
    }
    if (name === 'count_due_waiver_claims') return Response.json(0)
    return Response.json([])
  }
  try {
    const response = await withWorkContext({
      signal: new AbortController().signal,
      renewLease: async () => { calls.push('renew'); fixture.renew?.() },
    }, () => handler(new Request('http://localhost', {
      method: 'POST', body: JSON.stringify({ timezone, date }),
      headers: { 'x-internal-function-token': 'waiver-internal-test', 'content-type': 'application/json' },
    })))
    return { calls, pages, members, errors, status: response.status, processed: (await response.json()).processed }
  } finally {
    globalThis.fetch = nativeFetch
    console.error = nativeError
  }
}

export function registerNightlyAutoIrTests(handler: Handler) {
  for (const total of [1000, 1002]) {
    Deno.test(`nightly Auto IR visits ${total} teams once before trades, including a page split within a league`, async () => {
      const teams = Array.from({ length: total }, (_, i) => member(`team-${1000 + i}`, `league-${100 + Math.floor((i + 9) / 10)}`))
      const last = teams[999]
      const cursor = `(league_id.gt.${last.league_id},and(league_id.eq.${last.league_id},member_id.gt.${last.member_id}))`
      let reads = 0
      const result = await run(handler, {
        list: query => {
          if (++reads === 1) return Response.json(teams.slice(0, 1000))
          if (reads === 2 && total > 1000) return new Response('Unavailable', { status: 503 })
          return Response.json(query.get('or') === cursor ? teams.slice(1000) : [])
        },
      })
      assert.equal(result.processed, 1)
      assert.deepEqual(result.pages.map(page => page.get('or')), total === 1000 ? [null, cursor] : [null, cursor, cursor])
      for (const page of result.pages) assert.equal(page.get('order'), 'league_id.asc,member_id.asc')
      assert.deepEqual(result.members, teams.map(team => team.member_id))
      for (const [index, call] of result.calls.entries()) {
        if (call === 'get_nightly_auto_ir_members' || call === 'auto_manage_ir_service') assert.equal(result.calls[index - 1], 'renew')
      }
      assert.ok(result.calls.lastIndexOf('auto_manage_ir_service') < result.calls.indexOf('process_due_accepted_trades_atomic'))
    })
  }

  Deno.test('nightly Auto IR retries HTTP 500, a lock timeout and a transient skipped move, but not a roster refusal', async () => {
    let lists = 0
    let attempts = 0
    const result = await run(handler, {
      list: () => ++lists === 1 ? new Response('Server error', { status: 500 })
        : Response.json([member('first'), member('second'), member('third')]),
      manage: id => {
        if (id === 'first' && ++attempts === 1) return timeout()
        if (id === 'first' && attempts === 2) return Response.json({ skipped: [{ playerId: 'out', reason: 'conflict', sqlstate: '40001' }] })
        if (id === 'second') return Response.json({ code: 'P0001', message: 'Roster rule' }, { status: 400 })
        return Response.json({ skipped: [
          { playerId: 'locked', reason: 'game_started', sqlstate: 'P0001' },
          { playerId: 'reserved', reason: 'reserved' },
          { playerId: 'held', reason: 'trade capacity', sqlstate: 'PT409' },
        ] })
      },
    })
    assert.deepEqual(result.members, ['first', 'first', 'first', 'second', 'third'])
    assert.equal(result.errors.length, 1)
    assert.equal(result.processed, 1)
  })

  Deno.test('nightly Auto IR does not treat a failed SQL call inside a move as a roster refusal', async () => {
    const result = await run(handler, {
      manage: () => Response.json({ skipped: [{ playerId: 'out', reason: 'undefined function', sqlstate: '42883' }] }),
    })
    assert.equal(result.status, 500)
    assert.deepEqual(result.members, ['first'])
    assert.ok(!result.calls.includes('process_due_accepted_trades_atomic'))
  })

  for (const step of ['list', 'member']) {
    for (const fault of ['missing RPC', 'missing result']) {
      Deno.test(`nightly Auto IR stops before trades or claims on ${step} ${fault}`, async () => {
        const fail = () => fault === 'missing RPC'
          ? Response.json({ code: 'PGRST202', message: 'Missing RPC' }, { status: 404 })
          : Response.json(null)
        const result = await run(handler, step === 'list' ? { list: fail } : { manage: fail })
        assert.equal(result.status, 500)
        assert.equal(result.pages.length, 1)
        assert.equal(result.members.length, step === 'list' ? 0 : 1)
        assert.equal(result.calls.filter(call => call === 'process_waiver_batch').length, 1)
        assert.ok(!result.calls.includes('process_due_accepted_trades_atomic'))
      })
    }

    Deno.test(`nightly Auto IR leaves claims pending after repeated ${step} timeouts and prepares again on replay`, async () => {
      const failed = await run(handler, step === 'list'
        ? { list: () => Response.json({ code: '57014', message: 'statement timeout' }, { status: 500 }) }
        : { manage: timeout })
      assert.equal(failed.status, 500)
      assert.equal(failed.pages.length, step === 'list' ? 5 : 1)
      assert.equal(failed.members.length, step === 'list' ? 0 : 5)
      assert.equal(failed.calls.filter(call => call === 'process_waiver_batch').length, 1)
      assert.ok(!failed.calls.includes('process_due_accepted_trades_atomic'))
      assert.ok(!failed.calls.includes('settle_waiver_runs'))
      assert.ok(!failed.calls.includes('process_roster_floor_service'))
      const replay = await run(handler, {})
      assert.deepEqual(replay.members, ['first'])
      assert.equal(replay.processed, 1)
    })
  }

  Deno.test('nightly Auto IR stops before retrying a disconnected move if lease renewal fails during backoff', async () => {
    let waiting = false
    let renewals = 0
    const failed = await run(handler, {
      manage: () => { waiting = true; throw new TypeError('error sending request: connection closed before message completed') },
      renew: () => { if (waiting && ++renewals === 2) throw new Error('Work lease lost') },
    })
    assert.equal(failed.status, 500)
    assert.equal(renewals, 2)
    assert.deepEqual(failed.members, ['first'])
    assert.ok(!failed.calls.includes('process_due_accepted_trades_atomic'))
  })
}
