import {
  json,
  readJsonObject,
  requireUser,
  ServiceUnavailableError,
  stringField,
  throwDb,
  ValidationError,
} from '../_shared/apiRuntime.ts'
import { supabase } from '../_shared/supabase.ts'
import { pruneWebPushSubscriptions, webPushFanout, webPushVapidKeys } from '../_shared/notifications.ts'
import { assertSubscriptionKeys, isAllowedPushEndpoint } from '../_shared/webPush.ts'

const REVOCATION_CREDENTIAL_RE = /^[A-Za-z0-9_-]{43}$/

function revocationCredential(body: Record<string, unknown>): string {
  const credential = stringField(body, 'revocationCredential').trim()
  if (!REVOCATION_CREDENTIAL_RE.test(credential)) {
    throw new ValidationError('revocationCredential is invalid')
  }
  return credential
}

function createRevocationCredential(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

async function credentialHash(credential: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

type RpcError = { code?: string; message?: string }

function missingCredentialRpc(error: RpcError): boolean {
  return error.code === 'PGRST202'
}

const MAX_WEB_PUSH_SUBSCRIPTIONS_PER_USER = 10

function webPushEndpoint(body: Record<string, unknown>): string {
  const endpoint = stringField(body, 'endpoint').trim()
  if (endpoint.length > 2048 || !isAllowedPushEndpoint(endpoint)) {
    throw new ValidationError('endpoint is not a supported push service')
  }
  return endpoint
}

function webPushKey(body: Record<string, unknown>, key: 'p256dh' | 'auth'): string {

  return stringField(body, key).trim().replace(/=+$/g, '')
}

function webPushSubscriptionKeys(body: Record<string, unknown>): { p256dh: string; auth: string } {
  const keys = { p256dh: webPushKey(body, 'p256dh'), auth: webPushKey(body, 'auth') }
  try {
    assertSubscriptionKeys(keys)
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'subscription keys are invalid')
  }
  return keys
}

function webPushGeneration(body: Record<string, unknown>): number {
  const generation = body.generation
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0) {
    throw new ValidationError('generation must be a non-negative safe integer')
  }
  return generation
}

async function subscribeWebPush(userId: string, body: Record<string, unknown>) {
  const subscription = {
    endpoint: webPushEndpoint(body),
    ...webPushSubscriptionKeys(body),
  }
  const generation = webPushGeneration(body)
  const previous = revocationCredential(body)
  const credential = createRevocationCredential()
  const { data, error } = await supabase.rpc('register_web_push_atomic', {
    p_user_id: userId,
    p_endpoint: subscription.endpoint,
    p_p256dh: subscription.p256dh,
    p_auth: subscription.auth,
    p_expected_generation: generation,
    p_credential_hash: await credentialHash(previous),
    p_next_credential_hash: await credentialHash(credential),
  })
  if (error) {
    if (!missingCredentialRpc(error)) throwDb(error)
    throw new ServiceUnavailableError('Web push registration is temporarily unavailable. Please retry.')
  }
  const result = data?.[0]
  if (!result?.applied) return { applied: false as const }

  const { data: stale, error: staleError } = await supabase
    .from('web_push_subscriptions')
    .select('endpoint, user_id, updated_at')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
    .order('endpoint')
    .range(MAX_WEB_PUSH_SUBSCRIPTIONS_PER_USER, MAX_WEB_PUSH_SUBSCRIPTIONS_PER_USER + 50)

  if (staleError) console.error('Web push quota lookup failed', staleError)
  else if (stale?.length) {
    const { error: pruneError } = await pruneWebPushSubscriptions(stale)
    if (pruneError) console.error('Web push quota cleanup failed', pruneError)
  }
  return { applied: true as const, generation: result.generation, revocationCredential: credential }
}

async function unsubscribeWebPush(userId: string, endpoint: string) {
  const credential = createRevocationCredential()
  const { data, error } = await supabase.rpc('clear_web_push_for_user_atomic', {
    p_user_id: userId,
    p_endpoint: endpoint,
    p_next_credential_hash: await credentialHash(credential),
  })
  if (error) {
    if (!missingCredentialRpc(error)) throwDb(error)
    throw new ServiceUnavailableError('Web push cleanup is temporarily unavailable. Please retry.')
  }
  const result = data?.[0]
  return result?.applied
    ? { applied: true as const, generation: result.generation, revocationCredential: credential }
    : { applied: false as const }
}

async function revokeWebPush(body: Record<string, unknown>) {
  const endpoint = webPushEndpoint(body)
  const generation = webPushGeneration(body)
  const credential = revocationCredential(body)
  const next = createRevocationCredential()
  const { data, error } = await supabase.rpc('revoke_web_push_endpoint_atomic', {
    p_endpoint: endpoint,
    p_expected_generation: generation,
    p_credential_hash: await credentialHash(credential),
    p_next_credential_hash: await credentialHash(next),
  })
  if (error) {
    if (!missingCredentialRpc(error)) throwDb(error)
    throw new ServiceUnavailableError('Web push cleanup is temporarily unavailable. Please retry.')
  }
  const result = data?.[0]
  return result?.applied
    ? { applied: true as const, generation: result.generation, revocationCredential: next }
    : { applied: false as const }
}

async function registeredWebPush(userId: string, body: Record<string, unknown>): Promise<boolean> {
  const subscription = {
    endpoint: webPushEndpoint(body),
    ...webPushSubscriptionKeys(body),
  }
  const { data, error } = await supabase
    .from('web_push_subscriptions')
    .select('p256dh,auth')
    .eq('user_id', userId)
    .eq('endpoint', subscription.endpoint)
    .limit(1)
  if (error) throwDb(error)
  const row = Array.isArray(data) ? data[0] : null
  return Boolean(row && row.p256dh === subscription.p256dh && row.auth === subscription.auth)
}

async function handleWebPushRoute(req: Request, path: string): Promise<Response | null> {
  if (req.method !== 'POST') return null
  if (path === '/profile/web-push/config') {
    return json({ ok: true, publicKey: webPushVapidKeys()?.publicKey ?? null })
  }
  if (path === '/profile/web-push/status') {
    const body = await readJsonObject(req)
    const userId = await requireUser(req)
    return json({ ok: true, registered: await registeredWebPush(userId, body) })
  }
  if (path === '/profile/web-push/revoke') {
    await requireUser(req)
    const body = await readJsonObject(req)
    return json({ ok: true, ...await revokeWebPush(body) })
  }
  if (path === '/profile/web-push/subscribe') {
    const body = await readJsonObject(req)
    const userId = await requireUser(req)
    if (!webPushVapidKeys()) throw new ServiceUnavailableError('Web push is not configured.')
    const result = await subscribeWebPush(userId, body)
    if (!result.applied) {
      return json({ ok: false, code: 'WEB_PUSH_STALE', error: 'Notification registration changed. Enable notifications again.' }, 409)
    }
    return json({ ok: true, ...result })
  }
  if (path === '/profile/web-push/unsubscribe') {
    const body = await readJsonObject(req)
    const userId = await requireUser(req)
    const result = await unsubscribeWebPush(userId, webPushEndpoint(body))
    return json({ ok: true, ...result })
  }
  if (path === '/profile/web-push/test') {
    const userId = await requireUser(req)
    if (!webPushVapidKeys()) throw new ServiceUnavailableError('Web push is not configured.')
    const summary = await webPushFanout([{
      userId,
      title: 'Pancake',
      body: 'Notifications are working on this device. 🥞',
      category: 'activity',
    }])
    return json({ ok: true, ...summary })
  }
  return null
}

export async function handleProfileRoute(req: Request, path: string): Promise<Response | null> {
  if (path.startsWith('/profile/web-push/')) return handleWebPushRoute(req, path)
  return null
}
