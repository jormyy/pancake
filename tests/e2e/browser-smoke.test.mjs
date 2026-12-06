import assert from 'node:assert/strict'
import test from 'node:test'
import {
  dedupeRoutesByLabel,
  expectedShellCacheName,
  hasRestoredOriginalWorker,
  NAVIGATION_SWEEP_ROUTES,
  workerUpdateFailures,
} from './browser-smoke.mjs'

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

const originalVersion = 'pancake-release-1'
const testVersion = 'pancake-e2e-update-1000'

const validWorkerUpdateProof = {
  originalVersion,
  testVersion,
  oldCachesDeleted: true,
  newShellCache: `${testVersion}-public-v1-shell`,
  workerWaitingAfterUpdate: false,
  controllerChanged: true,
  pageReloaded: true,
  restoredOriginalWorker: true,
}

test('expected shell cache name uses the public-v1 identity', () => {
  assert.equal(expectedShellCacheName(testVersion), `${testVersion}-public-v1-shell`)
  assert.equal(expectedShellCacheName(originalVersion), `${originalVersion}-public-v1-shell`)
  assert.notEqual(expectedShellCacheName(testVersion), `${testVersion}-shell`)
})

test('valid worker update proof passes', () => {
  assert.deepEqual(workerUpdateFailures(validWorkerUpdateProof), [])
})

test('broken and legacy new shell cache names fail worker update proof', () => {
  for (const newShellCache of [`${testVersion}-shell`, null, `${originalVersion}-public-v1-shell`]) {
    const failures = workerUpdateFailures({ ...validWorkerUpdateProof, newShellCache })
    assert.ok(failures.includes('new shell cache is missing'), `expected failure for ${String(newShellCache)}`)
  }
  assert.ok(workerUpdateFailures({ ...validWorkerUpdateProof, oldCachesDeleted: false }).includes('old worker caches remain'))
})

test('restoration helper accepts only the original public-v1 shell without leftover test caches', () => {
  assert.equal(hasRestoredOriginalWorker({
    cacheNames: [`${originalVersion}-public-v1-shell`, `${originalVersion}-public-v1-assets`],
    originalVersion,
    testVersion,
  }), true)
  for (const cacheNames of [
    [`${originalVersion}-public-v1-assets`],
    [`${originalVersion}-shell`],
    [`${originalVersion}-public-v1-shell`, `${testVersion}-public-v1-shell`],
    [`${originalVersion}-public-v1-shell`, `${testVersion}-public-v1-assets`],
    null,
  ]) {
    assert.equal(hasRestoredOriginalWorker({ cacheNames, originalVersion, testVersion }), false)
  }
})

test('wrong or incomplete restoration fails worker update proof', () => {
  const failures = workerUpdateFailures({ ...validWorkerUpdateProof, restoredOriginalWorker: false })
  assert.ok(failures.includes('original release worker was not restored'))
})
