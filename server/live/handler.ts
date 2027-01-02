import { createSnapshotSource } from './snapshot.ts'
import type { LiveSnapshot } from '../../core/src/live/overlay.ts'

const REFRESH_MS = 20000
const cachePolicy = 'public, max-age=0, s-maxage=20, stale-while-revalidate=10, stale-if-error=90'

function offSwitch() {
  const runtime = globalThis as typeof globalThis & { process?: { env: Record<string,string | undefined> }; Deno?: { env: { get(name: string): string | undefined } } }
  return (runtime.Deno?.env.get('LIVE_SCORES_OFF') ?? runtime.process?.env.LIVE_SCORES_OFF) === '1'
}

// FNV-1a over the body, synchronous so a reply needs no extra turn. It only has to tell one snapshot from the next.
function entityTag(body: string) {
  let low = 0x811c9dc5, high = 0x050c5d1f
  for (let index = 0; index < body.length; index++) {
    low = Math.imul(low ^ body.charCodeAt(index), 0x01000193)
    high = Math.imul(high ^ body.charCodeAt(index), 0x01000193)
  }
  return `"${body.length.toString(16)}-${(low >>> 0).toString(16)}-${(high >>> 0).toString(16)}"`
}

function reply(request: Request, body: string, headers: Record<string,string>) {
  const etag = entityTag(body)
  if (request.headers.get('if-none-match')?.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag)) {
    return new Response(null, { status: 304, headers: { ...headers, etag } })
  }
  return new Response(request.method === 'HEAD' ? null : body, { headers: { ...headers, etag } })
}

export function createLiveHandler(options: { now?: () => number; disabled?: () => boolean; source?: (date: string) => Promise<LiveSnapshot> } = {}) {
  const now = options.now ?? Date.now
  const disabled = options.disabled ?? offSwitch
  const source = options.source ?? createSnapshotSource(now)
  const lastGood = new Map<string, { body: string; capturedAt: number }>()
  const refreshAt = new Map<string,number>()
  const inFlight = new Map<string,Promise<LiveSnapshot>>()
  return async (request: Request): Promise<Response> => {
    const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' }
    if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405,headers:{...headers,allow:'GET, HEAD','cache-control':'no-store'}})
    const url = new URL(request.url)
    const date = url.searchParams.get('date') ?? url.pathname.split('/').at(-1) ?? ''
    const day = new Date(now()).toLocaleDateString('en-CA',{timeZone:'America/New_York'})
    const previous = new Date(Date.parse(`${day}T12:00:00Z`)-86400000).toISOString().slice(0,10)
    for (const key of refreshAt.keys()) if (key !== day && key !== previous) { lastGood.delete(key); refreshAt.delete(key) }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || ![day,previous].includes(date)
      || url.searchParams.getAll('date').length > 1
      || [...url.searchParams.keys()].some(key => key !== 'date')) return Response.json({error:'Date is outside the live window'},{status:400,headers:{...headers,'cache-control':'no-store'}})
    const canonical = `/api/live/${date}`
    if (url.pathname !== '/api/live/[date]' && url.pathname !== canonical) {
      return new Response(null,{status:308,headers:{...headers,location:canonical,'cache-control':'no-store'}})
    }
    try {
      let snapshot: LiveSnapshot
      if (disabled()) {
        lastGood.clear()
        refreshAt.clear()
        snapshot = { version:1,mode:'database',date,capturedAt:now(),games:[] }
      }
      else {
        let pending = inFlight.get(date)
        if (!pending) {
          if (now() < (refreshAt.get(date) ?? 0)) {
            const saved = lastGood.get(date)
            if (!saved || now()-saved.capturedAt > 120000) throw new Error('Live refresh is backing off')
            return reply(request,saved.body,{...headers,
              'cache-control':`public, max-age=0, s-maxage=${Math.max(1,Math.ceil(Math.min(refreshAt.get(date)!-now(),120000-(now()-saved.capturedAt))/1000))}`})
          }
          refreshAt.set(date,now()+REFRESH_MS)
          pending = source(date).finally(() => { inFlight.delete(date) })
          inFlight.set(date,pending)
        }
        snapshot = await pending
      }
      const body = JSON.stringify(snapshot)
      if (new TextEncoder().encode(body).length > 1000000) throw new Error('Live snapshot exceeds the payload budget')
      if (snapshot.mode === 'public') lastGood.set(date,{ body, capturedAt: snapshot.capturedAt })
      return reply(request,body,{...headers,'cache-control':cachePolicy})
    } catch {
      const saved = lastGood.get(date)
      const remaining = saved ? 120000 - (now() - saved.capturedAt) : 0
      if (saved && remaining > 0 && remaining <= 120000) return reply(request, saved.body,
        { ...headers, 'cache-control': `public, max-age=0, s-maxage=${Math.min(REFRESH_MS/1000,Math.ceil(remaining/1000))}`, 'x-live-snapshot-fallback': '1' })
      return Response.json({error:'Live scores are temporarily unavailable'},{status:503,headers:{...headers,'cache-control':'no-store'}})
    }
  }
}
