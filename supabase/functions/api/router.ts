import { json, handleApiRequest, routePath } from '../_shared/apiRuntime.ts'
import { handleBeaconRoute } from './beacons/index.ts'
import { handleDraftRoute } from './draft.ts'
import { handleE2eRoute } from './e2e.ts'
import { handleGamesRoute } from './games.ts'
import { handleLeagueRoute } from './league.ts'
import { handlePlayoffRoute } from './playoffs.ts'
import { handlePlayersRoute } from './players.ts'
import { handleProfileRoute } from './profile.ts'
import { handleSyncRoute } from './sync.ts'
import { handleTradeRoute } from './trades.ts'
import { handleTradeActivationWork, handleTradeEstimateWork } from './tradeEstimateWork.ts'
import { handlePickPredictionWork } from './pickPredictionWork.ts'
import { handleWaiverRoute } from './waivers.ts'
import { handleVersionRoute } from './version/index.ts'
import { handleViewRoute } from './views/index.ts'
import { handlePublicRoute } from './public/index.ts'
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
    case 'beacons': return await handleBeaconRoute(req, path)
    case 'version': return await handleVersionRoute(req, path)
    case 'views': return await handleViewRoute(req, path)
    case 'e2e': return await handleE2eRoute(req, path)
    case 'games': return await handleGamesRoute(req, path)
    case 'players': return await handlePlayersRoute(req, path)
    case 'profile': return await handleProfileRoute(req, path)
    case 'league': return await handleLeagueRoute(req, path)
    case 'waivers': return await handleWaiverRoute(req, path)
    case 'trades': return await handleTradeRoute(req, path)
    case 'draft': return await handleDraftRoute(req, path)
    case 'playoffs': return await handlePlayoffRoute(req, path)
    case 'sync': return await handleSyncRoute(req, path)
    default: return null
  }
}

async function routeApiRequest(req: Request): Promise<Response> {
  const path = routePath(req)
  if (path.startsWith('/public/')) {
    const publicResponse = await handlePublicRoute(req, path)
    if (publicResponse) return publicResponse
  }
  if (req.method === 'POST') {
    if (path === '/trades/pick-values-work') return handlePickPredictionWork(req)
    if (path === '/trades/estimate-work') return handleTradeEstimateWork(req)
    if (path === '/trades/activation-work') return handleTradeActivationWork(req)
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
