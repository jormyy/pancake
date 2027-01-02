import { json, ValidationError, withCors } from '../_shared/apiRuntime.ts'

const NBA_ID_RE = /^\d{3,10}$/
const HEADSHOT_CACHE_CONTROL = 'public, max-age=604800, stale-while-revalidate=86400'
// The NBA answers 304 only when both request headers are sent.
const VALIDATOR_REQUEST_HEADERS = ['if-none-match', 'if-modified-since']
const VALIDATOR_RESPONSE_HEADERS = ['etag', 'last-modified']

function copyHeaders(from: Headers, names: string[], base: Record<string, string>): Headers {
  const headers = new Headers(base)
  for (const name of names) {
    const value = from.get(name)
    if (value) headers.set(name, value)
  }
  return headers
}

export async function handlePlayersRoute(req: Request, path: string): Promise<Response | null> {
  const match = path.match(/^\/players\/headshot\/(\d+)$/)
  if (!match) return null
  if (req.method !== 'GET') return json({ ok: false, error: 'Method not allowed' }, 405)

  const nbaId = match[1]
  if (!NBA_ID_RE.test(nbaId)) throw new ValidationError('Invalid NBA player id')

  const headers = copyHeaders(req.headers, VALIDATOR_REQUEST_HEADERS, { 'User-Agent': 'PancakeApp/1.0' })
  const upstream = await fetch(`https://cdn.nba.com/headshots/nba/latest/260x190/${nbaId}.png`, {
    headers,
    signal: AbortSignal.timeout(10_000),
  })
  const kept = copyHeaders(upstream.headers, VALIDATOR_RESPONSE_HEADERS, { 'Cache-Control': HEADSHOT_CACHE_CONTROL })
  if (upstream.status === 304) return withCors(new Response(null, { status: 304, headers: kept }))
  if (!upstream.ok || !upstream.body) {
    return json({ ok: false, error: 'Headshot not found' }, upstream.status === 404 ? 404 : 502)
  }

  kept.set('Content-Type', upstream.headers.get('content-type') ?? 'image/png')
  return withCors(new Response(upstream.body, { status: 200, headers: kept }))
}
