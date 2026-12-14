import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import matrix from './e2e/surface-matrix.json'

function runFromSpacedPath(script: string, cwd?: string) {
  const temp = mkdtempSync(path.join(tmpdir(), 'pancake-'))
  try {
    // Preserve the space even on CI, and keep invalid-input probes away from the checkout's .env.
    const checkout = path.join(temp, 'verification checkout')
    symlinkSync(process.cwd(), checkout, 'junction')
    return spawnSync(process.execPath, [
      '--preserve-symlinks-main', '--experimental-strip-types', path.join(checkout, script),
    ], {
      cwd: cwd ?? temp,
      encoding: 'utf8',
      env: { NODE_ENV: 'test', E2E_EXPECTED_RELEASE_SHA: 'HEAD', E2E_FRONTEND_URL: 'https://example.invalid' },
    })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

it.each([
  ['tests/e2e/seed-league.mjs', 'Missing required E2E environment'],
  ['scripts/stamp-release-provenance.mjs', 'Release marker requires a full commit SHA'],
  ['tests/e2e/web-targets.mjs', 'Web matrix requires a local stack'],
  ['tests/e2e/soak-shard-plan-check.mjs', 'Soak shard plan check failed: Deployed schema version must be numeric'],
  ['tests/e2e/release-soak-migration-plan.mjs', 'Error: Deployed schema version must be numeric'],
])('%s rejects invalid input instead of silently succeeding in a checkout with spaces', (script, message) => {
  const result = runFromSpacedPath(script)
  expect(result.status, result.stderr).toBe(1)
  expect(result.stderr).toContain(message)
})

it('imports the migration planner without starting its command when Node has no main script', () => {
  const result = spawnSync(process.execPath, [
    '--import', './tests/e2e/release-soak-migration-plan.mjs', '--eval', '',
  ], { encoding: 'utf8', env: { NODE_ENV: 'test' } })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toBe('')
  expect(result.stderr).toBe('')
})

it('reports the repository surface matrix instead of silently succeeding in a checkout with spaces', () => {
  const result = runFromSpacedPath('tests/e2e/surface-matrix.mjs', process.cwd())
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({
    status: 'PASS',
    surfaces: matrix.surfaces.length,
    backgrounds: matrix.backgrounds.length,
    dataClasses: matrix.dataClasses.length,
    functions: matrix.functions.length,
  })
})
