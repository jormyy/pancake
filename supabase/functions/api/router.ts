import { json, handleApiRequest, routePath } from '../_shared/apiRuntime.ts'
import { EDGE_ARTIFACT_DIGEST, RELEASE_COMMIT_SHA } from '../_shared/releaseMetadata.ts'
import { compressApiResponse } from '../_shared/compression.ts'

const HEALTH_PAYLOAD = JSON.stringify({
  ok: true,
  service: 'pancake-supabase-api',
  runtime: 'supabase-edge',
  commitSha: RELEASE_COMMIT_SHA,
  edgeArtifactDigest: EDGE_ARTIFACT_DIGEST,
})
const HEALTH_HEADERS = { 'Content-Type': 'application/json' }

function firstSegment(path: string): string {
  const slash = path.indexOf('/', 1)
  return slash === -1 ? path.slice(1) : path.slice(1, slash)
}

async function dispatchRoute(req: Request, path: string): Promise<Response | null> {
  switch (firstSegment(path)) {
    case 'beacons': return await (await import('./beacons/index.ts')).handleBeaconRoute(req, path)
    case 'version': return await (await import('./version/index.ts')).handleVersionRoute(req, path)
    case 'views': return await (await import('./views/index.ts')).handleViewRoute(req, path)
    case 'e2e': return await (await import('./e2e.ts')).handleE2eRoute(req, path)
    case 'games': return await (await import('./games.ts')).handleGamesRoute(req, path)
    case 'players': return await (await import('./players.ts')).handlePlayersRoute(req, path)
    case 'profile': return await (await import('./profile.ts')).handleProfileRoute(req, path)
    case 'league': return await (await import('./league.ts')).handleLeagueRoute(req, path)
    case 'waivers': return await (await import('./waivers.ts')).handleWaiverRoute(req, path)
    case 'trades': return await (await import('./trades.ts')).handleTradeRoute(req, path)
    case 'draft': return await (await import('./draft.ts')).handleDraftRoute(req, path)
    case 'playoffs': return await (await import('./playoffs.ts')).handlePlayoffRoute(req, path)
    case 'sync': return await (await import('./sync.ts')).handleSyncRoute(req, path)
    default: return null
  }
}

async function routeApiRequest(req: Request): Promise<Response> {
  const path = routePath(req)
  if (path.startsWith('/public/')) {
    const { handlePublicRoute } = await import('./public/index.ts')
    const publicResponse = await handlePublicRoute(req, path)
    if (publicResponse) return publicResponse
  }
  if (req.method === 'POST') {
    if (path === '/trades/pick-values-work') return (await import('./pickPredictionWork.ts')).handlePickPredictionWork(req)
    if (path === '/picks/slot-projections-work') return (await import('./pickSlotProjectionWork.ts')).handlePickSlotProjectionWork(req)
    if (path === '/trades/estimate-work') return (await import('./tradeEstimateWork.ts')).handleTradeEstimateWork(req)
    if (path === '/trades/activation-work') return (await import('./tradeEstimateWork.ts')).handleTradeActivationWork(req)
  }
  return handleApiRequest(req, 'api', async () => {
    if (req.method === 'GET' && path === '/health') {
      return new Response(HEALTH_PAYLOAD, { status: 200, headers: HEALTH_HEADERS })
    }
    const route = await dispatchRoute(req, path)
    return route ?? json({ ok: false, error: 'Not found' }, 404)
  })
}

export async function handleApiRoute(req: Request): Promise<Response> {
  return compressApiResponse(req, await routeApiRequest(req))
}
