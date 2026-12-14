import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'

it.each([
  ['tests/e2e/seed-league.mjs', 'Missing required E2E environment'],
  ['scripts/stamp-release-provenance.mjs', 'Release marker requires a full commit SHA'],
  ['tests/e2e/web-targets.mjs', 'Web matrix requires a local stack'],
])('%s rejects invalid input instead of silently succeeding in a checkout with spaces', (script, message) => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'pancake-'))
  try {
    // Keep the space in the entry path even on CI, without copying the checkout or reading its .env.
    const checkout = path.join(cwd, 'verification checkout')
    symlinkSync(process.cwd(), checkout, 'junction')
    const result = spawnSync(process.execPath, [
      '--preserve-symlinks-main', '--experimental-strip-types', path.join(checkout, script),
    ], {
      cwd,
      encoding: 'utf8',
      env: { NODE_ENV: 'test', E2E_EXPECTED_RELEASE_SHA: 'HEAD', E2E_FRONTEND_URL: 'https://example.invalid' },
    })
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain(message)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
