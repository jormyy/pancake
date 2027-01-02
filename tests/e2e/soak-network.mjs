import { createClient } from '@supabase/supabase-js'
import { randomUUID } from 'node:crypto'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const postJson = async (url, body) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${url} returned ${response.status}`)
  return response.json()
}

export const backendUrl = (env, pathname) => {
  const base = env.apiBaseUrl.endsWith('/') ? env.apiBaseUrl : `${env.apiBaseUrl}/`
  return new URL(pathname.replace(/^\/+/, ''), base).toString()
}

const requestIdFor = (body) => body?.requestId ?? randomUUID()

export const backendJson = async (env, pathname, body = {}) => {
  const response = await fetch(backendUrl(env, pathname), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-e2e-secret': env.e2eAdminSecret,
      'x-request-id': requestIdFor(body),
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`${pathname} returned ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`)
  }
  return response.json()
}

export const backendGetJson = async (env, pathname) => {
  const response = await fetch(backendUrl(env, pathname), {
    headers: { 'x-e2e-secret': env.e2eAdminSecret },
  })
  if (!response.ok) throw new Error(`${pathname} returned ${response.status}`)
  return response.json()
}

export const backendAuthedJson = async (env, pathname, token, body = {}) => {
  const requestId = requestIdFor(body)
  const response = await fetch(backendUrl(env, pathname), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'x-request-id': requestId,
      'content-type': 'application/json',
    },
    body: JSON.stringify(pathname.startsWith('/trades/') ? { ...body, requestId } : body),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`${pathname} returned ${response.status}${text ? `: ${text}` : ''}`)
  }
  return response.json()
}

export const signInForAccessToken = async (env, email, password, label = 'E2E sign-in') => {
  if (!env.anonKey) {
    throw new Error(
      'E2E authenticated Edge API scenarios require E2E_SUPABASE_PUBLISHABLE_KEY or EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    )
  }
  const client = createClient(env.supabaseUrl, env.anonKey, { auth: { persistSession: false } })
  let lastError = null
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { data, error } = await client.auth.signInWithPassword({ email, password })
    if (!error) {
      const token = data.session?.access_token
      if (!token) throw new Error(`${label} for ${email} returned no access token`)
      return token
    }
    lastError = error
    if (!/rate limit/i.test(error.message) || attempt === 4) break
    await sleep((attempt + 1) * 5000)
  }
  throw new Error(`${label} failed for ${email}: ${lastError?.message ?? 'unknown error'}`)
}



const isTransientSupabaseError = (error) => {
  const message = String(error?.message ?? error ?? '')
  return /connection timeout|disconnect\/reset|upstream connect|fetch failed|network|ECONNRESET|ETIMEDOUT/i.test(message)
}

export const withSupabaseRetry = async (label, operation, attempts = 3) => {
  let latest
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    latest = await operation()
    if (!latest?.error || !isTransientSupabaseError(latest.error) || attempt === attempts) return latest
    await sleep(250 * attempt)
  }
  return latest
}
