import assert from 'node:assert/strict'

Deno.env.set('SUPABASE_URL', 'http://database.invalid')
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'fixture-key')
Deno.env.set('PANCAKE_EDGE_INTERNAL_TOKEN', 'fixture-token')

type Handler = (request: Request) => Promise<Response>
let handler: Handler
const descriptor = Object.getOwnPropertyDescriptor(Deno, 'serve')!
Object.defineProperty(Deno, 'serve', { value: (callback: Handler) => { handler = callback } })
try {
  await import('./index.ts')
} finally {
  Object.defineProperty(Deno, 'serve', descriptor)
}

Deno.test('sync-stats accepts a full simulated timestamp and queries its calendar day', async () => {
  const original = globalThis.fetch
  const ranges: unknown[] = []
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (path === '/rest/v1/sync_runs') return Response.json({ id: 'run' })
    assert.equal(path, '/rest/v1/rpc/get_score_sync_games')
    ranges.push(await request.json())
    return Response.json([])
  }
  try {
    const response = await handler(new Request('http://function.invalid/sync-stats', {
      method: 'POST', headers: { 'x-internal-function-token': 'fixture-token' },
      body: JSON.stringify({ date: '2026-10-29T18:30:00.000Z' }),
    }))
    assert.equal(response.status, 200)
    assert.deepEqual(ranges, [{ p_start_date: '2026-10-29', p_end_date: '2026-10-29' }])
  } finally {
    globalThis.fetch = original
  }
})
