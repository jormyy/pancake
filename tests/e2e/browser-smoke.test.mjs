import assert from 'node:assert/strict'
import test from 'node:test'
import { dedupeRoutesByLabel, NAVIGATION_SWEEP_ROUTES } from './browser-smoke.mjs'

const baseRoutes = [
  ['home', '/'],
  ['timeline', '/timeline'],
  ['players', '/players'],
  ['roster', '/roster'],
  ['trades', '/trades'],
  ['league', '/league'],
  ['dynasty', '/players?section=rankings'],
  ['profile', '/profile'],
]

const sweepRoutes = [
  ...NAVIGATION_SWEEP_ROUTES,
  ['create-league', '/create-league'],
  ['join-league', '/join-league'],
  ['commissioner-settings', '/commissioner-settings'],
  ['change-password', '/change-password'],
  ['notification-settings', '/notification-settings'],
  ['lineup', '/lineup'],
  ['other-matchup', '/matchup'],
  ['bracket', '/bracket'],
  ['draft-launcher', '/draft'],
  ['not-found', '/surface-contract-not-found'],
  ['claim-player', '/claim-player?playerId=1'],
  ['player-detail', '/player/1'],
  ['propose-trade', '/propose-trade?recipientMemberId=1'],
  ['team-roster', '/team-roster?memberId=1&teamName=Team'],
  ['draft-room', '/draft-room?draftId=1'],
  ['rookie-draft-room', '/rookie-draft-room?draftId=2'],
]

const routesByLabel = (entries) => {
  /** @type {Record<string, string>} */
  const routes = {}
  for (const entry of entries) {
    const [label, route] = entry
    if (!(label in routes)) routes[label] = route
  }
  return routes
}

test('full sweep route merging keeps every distinct route and a unique label set', () => {
  const merged = dedupeRoutesByLabel(baseRoutes, sweepRoutes)
  const labels = merged.map(([label]) => label)
  assert.equal(new Set(labels).size, labels.length)
  assert.equal(labels.filter((label) => label === 'timeline').length, 1)
  const expected = routesByLabel([...baseRoutes, ...sweepRoutes])
  assert.equal(merged.length, Object.keys(expected).length)
  assert.deepEqual(routesByLabel(merged), expected)
  assert.equal(routesByLabel(merged).timeline, '/timeline')
})

test('route merging without a sweep preserves the base route list', () => {
  assert.deepEqual(dedupeRoutesByLabel(baseRoutes, []), baseRoutes)
})
