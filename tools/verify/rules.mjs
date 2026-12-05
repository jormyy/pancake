import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'

export const PICK_YEAR_PROOF_FILES = [
  'pick-years-before.json',
  'pick-years-after.json',
  'pick-years-repeat.json',
  'pick-years-rollback.json',
  'pick-years-restored-candidate.json',
  'pick-years-migration-receipt.json',
  'pick-years-ui-after-receipt.json',
]

function canonicalPath(target) {
  const absolute = path.resolve(target)
  const suffix = []
  let cursor = absolute
  while (true) {
    try {
      return path.join(realpathSync.native(cursor), ...suffix.reverse())
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
      const parent = path.dirname(cursor)
      if (parent === cursor) return absolute
      suffix.push(path.basename(cursor))
      cursor = parent
    }
  }
}

export function assertCanonicalPath(target) {
  const absolute = path.resolve(target)
  const canonical = canonicalPath(absolute)
  assert.equal(canonical, absolute, `Use the canonical path (pwd -P): ${canonical}`)
}

export function assertNoPopulatedPassword(output) {
  const line = String(output).split('\n').filter(Boolean).at(-1)
  let value
  try { value = JSON.parse(line) } catch { value = line }
  while (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { break }
  }
  assert.equal(value, false, 'Do not capture a populated password form')
}

export function expectedRosterFloorAdds(count) {
  return Math.max(0, 16 - Number(count))
}

export function rosterFloorExpectation({ flag, seeded, triggered } = {}) {
  if (flag !== undefined && flag !== null) {
    const text = String(flag).trim()
    assert.ok(text !== '', '--expect-adds must be a non-negative integer')
    const expected = Number(text)
    assert.ok(Number.isInteger(expected) && expected >= 0, '--expect-adds must be a non-negative integer')
    return expected
  }
  if (triggered !== undefined && triggered !== null) return 0
  return seeded && typeof seeded === 'object' ? seeded.expectedAdds : seeded
}

export async function resetRosterFloorTrigger(dir) {
  await rm(path.join(dir, 'roster-floor-triggered.json'), { force: true })
}

export function assertRosterFloorDelta(delta, expected, leagueId) {
  assert.equal(delta.awards, expected, `Expected ${expected} roster floor awards, got ${delta.awards}`)
  assert.equal(delta.transactions, expected, `Expected ${expected} fa_add transactions, got ${delta.transactions}`)
  assert.equal(delta.rosterPlayers, expected, `Expected ${expected} roster players added, got ${delta.rosterPlayers}`)
  for (const league of delta.leagues.filter(entry => entry.leagueId !== leagueId)) {
    assert.equal(league.rosterPlayers, 0, `Expected no roster change in league ${league.leagueId}`)
    assert.equal(league.faAddTransactions, 0, `Expected no fa_add in league ${league.leagueId}`)
  }
}

export function assertPublicWebLocalTarget(api, { limitIp, forbidFile } = {}) {
  if (!limitIp && !forbidFile) return
  const { hostname } = new URL(api)
  assert.ok(hostname === '127.0.0.1' || hostname === 'localhost', 'Use --limit-ip and --forbid-file only against a disposable local stack')
}

export function publicWebPassed(receipt, allowSkips = false) {
  return receipt.failures.length === 0 && (allowSkips || receipt.skipped.length === 0)
}

function missingFiles(dir, files) {
  const present = new Set(existsSync(dir) ? readdirSync(dir) : [])
  return files.filter(file => !present.has(file))
}

export function missingReceiptFiles(dir, receipts) {
  return missingFiles(dir, receipts.flatMap(receipt => receipt.requiredFiles ?? []))
}

export function missingPickYearProof(dir) {
  const present = new Set(existsSync(dir) ? readdirSync(dir) : [])
  const missing = PICK_YEAR_PROOF_FILES.filter(file => !present.has(file))
  if (![...present].some(file => /^pick-years-recipe-.+\.log$/.test(file))) missing.push('pick-years-recipe-*.log')
  return missing
}

export function assertPickYearProof(dir) {
  const missing = missingPickYearProof(dir)
  assert.deepEqual(missing, [], `MISSING ${missing.join(', ')}`)
}

export function assertCatalogMatch(left, right) {
  for (const file of ['pick-years-security-catalog.json', 'pick-years-schema-history.json']) {
    const leftCatalog = JSON.parse(readFileSync(path.join(left, file), 'utf8'))
    const rightCatalog = JSON.parse(readFileSync(path.join(right, file), 'utf8'))
    assert.deepEqual(leftCatalog, rightCatalog, `${file} differs between evidence directories`)
  }
}
