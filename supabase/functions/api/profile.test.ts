import { strict as assert } from 'node:assert'

const user = '10000000-0000-4000-8000-000000000011'
const other = '10000000-0000-4000-8000-000000000012'
const endpoint = 'https://web.push.apple.com/profile-status-fixture'
const p256dh = 'BPcMbnWQL5GOYX_5LKZXT6sLmHiMsJSiEvIFvfcDvX7IZ9qqtq68onpTPEYmyxSQNiH7UD_98AUcQ12kBoxz_0s'
const otherP256dh = `${p256dh.slice(0, -1)}B`
const auth = 'A'.repeat(22)
const otherAuth = 'B'.repeat(22)
const rows = new Map<string, { userId: string; p256dh: string; auth: string }>()
const controls = new Map<string, { generation: number; credentialHash: string }>()
const reads: string[] = []
const hash = async (value: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
    .map((byte) => byte.toString(16).padStart(2, '0')).join('')

const backend = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, (request) => {
  const url = new URL(request.url)
  if (url.pathname === '/auth/v1/user') {
    if (!request.headers.get('authorization')?.startsWith('Bearer ')) {
      return Response.json({ message: 'invalid token' }, { status: 401 })
    }
    return Response.json({ id: user })
  }
  if (url.pathname === '/rest/v1/web_push_subscriptions') {
    reads.push(url.search)
    const userId = url.searchParams.get('user_id')?.replace('eq.', '')
    const requested = url.searchParams.get('endpoint')?.replace('eq.', '')
    const row = rows.get(requested ?? '')
    return Response.json(row && row.userId === userId ? [{ p256dh: row.p256dh, auth: row.auth }] : [])
  }
  if (url.pathname === '/rest/v1/rpc/revoke_web_push_endpoint_atomic') {
    return request.json().then((body) => {
      const control = controls.get(body.p_endpoint)
      if (!control || control.generation !== body.p_expected_generation
        || control.credentialHash !== body.p_credential_hash) {
        return Response.json([{ applied: false, generation: null }])
      }
      const generation = control.generation + 1
      controls.set(body.p_endpoint, { generation, credentialHash: body.p_next_credential_hash })
      rows.delete(body.p_endpoint)
      return Response.json([{ applied: true, generation }])
    })
  }
  return new Response('not found', { status: 404 })
})

Deno.env.set('SUPABASE_URL', `http://127.0.0.1:${(backend.addr as Deno.NetAddr).port}`)
Deno.env.set('PANCAKE_SUPABASE_SECRET_KEY', 'sb_secret_profile_fixture')
const { handleProfileRoute } = await import('./profile.ts')

function statusRequest(body: unknown, token: string | null = 'valid-token'): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-request-id': crypto.randomUUID() }
  if (token) headers.authorization = `Bearer ${token}`
  return new Request('http://localhost/functions/v1/api/profile/web-push/status', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

function revokeRequest(body: unknown, token: string | null = 'valid-token'): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-request-id': crypto.randomUUID() }
  if (token) headers.authorization = `Bearer ${token}`
  return new Request('http://localhost/functions/v1/api/profile/web-push/revoke', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

Deno.test('reports a registration only for the signed-in user and stored keys', async () => {
  rows.set(endpoint, { userId: user, p256dh, auth })
  reads.length = 0
  const response = await handleProfileRoute(statusRequest({ endpoint, p256dh, auth }), '/profile/web-push/status')
  assert.equal(response?.status, 200)
  assert.deepEqual(await response!.json(), { ok: true, registered: true })
  assert.match(reads[0], new RegExp(`user_id=eq\\.${user}`))
  assert.match(reads[0], /endpoint=eq\./)

  const staleKey = await handleProfileRoute(statusRequest({ endpoint, p256dh: otherP256dh, auth }), '/profile/web-push/status')
  assert.deepEqual(await staleKey!.json(), { ok: true, registered: false })

  const staleAuth = await handleProfileRoute(statusRequest({ endpoint, p256dh, auth: otherAuth }), '/profile/web-push/status')
  assert.deepEqual(await staleAuth!.json(), { ok: true, registered: false })

  rows.set(endpoint, { userId: other, p256dh, auth })
  const foreign = await handleProfileRoute(statusRequest({ endpoint, p256dh, auth }), '/profile/web-push/status')
  assert.deepEqual(await foreign!.json(), { ok: true, registered: false })

  rows.delete(endpoint)
  const missing = await handleProfileRoute(statusRequest({ endpoint, p256dh, auth }), '/profile/web-push/status')
  assert.deepEqual(await missing!.json(), { ok: true, registered: false })
})

Deno.test('refuses an endpoint outside a supported push service before reading', async () => {
  reads.length = 0
  await assert.rejects(
    () => handleProfileRoute(statusRequest({ endpoint: 'https://example.com/not-a-push-service', p256dh, auth }), '/profile/web-push/status'),
    /push service/,
  )
  assert.equal(reads.length, 0)
})

Deno.test('refuses malformed subscription keys before reading', async () => {
  reads.length = 0
  await assert.rejects(
    () => handleProfileRoute(statusRequest({ endpoint, p256dh: 'A'.repeat(60), auth }), '/profile/web-push/status'),
    /p256dh/,
  )
  assert.equal(reads.length, 0)
})

Deno.test('requires authentication for a device registration read', async () => {
  rows.set(endpoint, { userId: user, p256dh, auth })
  await assert.rejects(
    () => handleProfileRoute(statusRequest({ endpoint, p256dh, auth }, null), '/profile/web-push/status'),
    /Authorization/,
  )
})

Deno.test('revokes a previous owner registration with its stored credential', async () => {
  const previousCredential = 'R'.repeat(43)
  rows.set(endpoint, { userId: other, p256dh, auth })
  controls.set(endpoint, { generation: 4, credentialHash: await hash(previousCredential) })
  const response = await handleProfileRoute(
    revokeRequest({ endpoint, generation: 4, revocationCredential: previousCredential }),
    '/profile/web-push/revoke',
  )
  assert.equal(response?.status, 200)
  const receipt = await response!.json()
  assert.equal(receipt.ok, true)
  assert.equal(receipt.applied, true)
  assert.equal(receipt.generation, 5)
  assert.match(receipt.revocationCredential, /^[A-Za-z0-9_-]{43}$/)
  assert.notEqual(receipt.revocationCredential, previousCredential)
  assert.equal(rows.has(endpoint), false)
  assert.equal(controls.get(endpoint)?.credentialHash, await hash(receipt.revocationCredential))
})

Deno.test('refuses a revoke with the wrong credential or generation', async () => {
  const previousCredential = 'R'.repeat(43)
  rows.set(endpoint, { userId: other, p256dh, auth })
  controls.set(endpoint, { generation: 4, credentialHash: await hash(previousCredential) })
  const wrongCredential = await handleProfileRoute(
    revokeRequest({ endpoint, generation: 4, revocationCredential: 'S'.repeat(43) }),
    '/profile/web-push/revoke',
  )
  assert.deepEqual(await wrongCredential!.json(), { ok: true, applied: false })
  const wrongGeneration = await handleProfileRoute(
    revokeRequest({ endpoint, generation: 3, revocationCredential: previousCredential }),
    '/profile/web-push/revoke',
  )
  assert.deepEqual(await wrongGeneration!.json(), { ok: true, applied: false })
  assert.equal(rows.has(endpoint), true)
  assert.equal(controls.get(endpoint)?.generation, 4)
})

Deno.test('requires authentication for a device revocation', async () => {
  await assert.rejects(
    () => handleProfileRoute(
      revokeRequest({ endpoint, generation: 4, revocationCredential: 'R'.repeat(43) }, null),
      '/profile/web-push/revoke',
    ),
    /Authorization/,
  )
})

Deno.test('ignores non-status profile routes', async () => {
  assert.equal(await handleProfileRoute(statusRequest({ endpoint }, null), '/profile/web-push/other'), null)
  assert.equal(await handleProfileRoute(new Request('http://localhost/functions/v1/api/profile/web-push/status'), '/profile/web-push/status'), null)
})
