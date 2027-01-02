import assert from 'node:assert/strict'

Deno.env.set('SUPABASE_URL', 'http://127.0.0.1:1')
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'sb_secret_test')
const { handlePlayersRoute } = await import('./players.ts')

Deno.test('a photo the browser already holds is confirmed without sending it again', async () => {
  const original = globalThis.fetch
  const sent: Headers[] = []
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    sent.push(headers)
    const kept = { etag: '"photo-1"', 'last-modified': 'Tue, 01 Dec 2026 10:00:00 GMT', 'cache-control': 'private, max-age=43200' }
    return Promise.resolve(headers.has('if-none-match') && headers.has('if-modified-since')
      ? new Response(null, { status: 304, headers: kept })
      : new Response('photo', { status: 200, headers: { ...kept, 'content-type': 'image/png' } }))
  }) as typeof fetch
  try {
    const url = 'https://pancake.test/players/headshot/1629018'
    const first = (await handlePlayersRoute(new Request(url), '/players/headshot/1629018'))!
    assert.deepEqual([first.status, await first.text(), first.headers.get('content-type')], [200, 'photo', 'image/png'])
    assert.deepEqual(sent[0].has('if-none-match'), false)

    const again = (await handlePlayersRoute(new Request(url, { headers: {
      'if-none-match': first.headers.get('etag')!, 'if-modified-since': first.headers.get('last-modified')!,
    } }), '/players/headshot/1629018'))!
    assert.deepEqual([again.status, again.body], [304, null])
    // Both answers keep the photo for a week, not the NBA's twelve hours.
    for (const response of [first, again]) assert.deepEqual(response.headers.get('cache-control')?.startsWith('public, max-age=604800'), true)
  } finally {
    globalThis.fetch = original
  }
})
