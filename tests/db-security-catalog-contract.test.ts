import { attestedMigrationFiles, convergenceAfter, copyAttestedMigrations } from './helpers/attested-migrations'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { parseCatalogOptions, validateCatalogTarget, validateSecurityCatalog } from './e2e/db-security-catalog-contract.mjs'
import { hostedQueries, installSupabaseCli } from './helpers/supabase-cli-stand-in'

const release = JSON.parse(readFileSync('tests/e2e/release-history-attestations.json', 'utf8'))
const contract = JSON.parse(readFileSync('tests/e2e/db-security-catalog-attestations.json', 'utf8'))
const files = attestedMigrationFiles
type Phase = 'pre-migration' | 'post-migration'
const fixture = (phase: Phase) => {
  const history = files.slice(0, phase === 'pre-migration' ? contract.preMigration.count : files.length)
    .map(({ filename }) => {
      const version = filename.split('_')[0]
      const alias = release.aliases.find((row: { version: string }) => row.version === version)
      const fingerprint = alias ?? release.approvedMigrations.find((row: { version: string }) => row.version === version)
      return { version, name: alias?.deployedName ?? filename.slice(version.length + 1, -4),
        statementCount: fingerprint?.statementCount ?? 0, statementsSha256: fingerprint?.statementsSha256 ?? '' }
    })
  const section = (name: string) => structuredClone([...contract.common[name], ...contract.phases[phase][name]])
  const catalog = { replicationRole: 'origin', serviceRoleMissingReads: 0,
    functions: section('functions'), triggers: section('triggers'), policies: section('policies'),
    tables: section('tables'), indexes: section('indexes') }
  return { phase, target: 'linked', projectRef: release.projectRef, repositoryFiles: structuredClone(files),
    history: { history, functions: convergenceAfter(history.map(({ version }) => version)), oldHelperCount: 0, oldHelperReferenceCount: 0 }, catalog }
}

it.each(['pre-migration', 'post-migration'] as const)('accepts the exact %s schema, including its cron contract', (phase) => {
  const input = fixture(phase)
  const result = validateSecurityCatalog(input)
  expect(result.migrationCount).toBe(phase === 'pre-migration' ? contract.preMigration.count : files.length)
  const cron = input.catalog.functions.find((row: { name: string }) => row.name === (phase === 'pre-migration' ? 'invoke_edge_function_at_et_time' : 'dispatch_work'))
  expect(cron.identityArguments.includes('p_now')).toBe(phase === 'pre-migration')
  expect(cron.anonExecute).toBe(false)
  expect(cron.authenticatedExecute).toBe(false)
  expect(cron.serviceRoleExecute).toBe(true)
})

it.each([
  ['pre-migration', 'post-migration'], ['post-migration', 'pre-migration'],
] as const)('rejects a %s request on the %s database', (requested, actual) => {
  expect(() => validateSecurityCatalog({ ...fixture(actual), phase: requested })).toThrow(`exact ${requested} contract`)
})

it.each(['pre-migration', 'post-migration'] as const)('requires every existing %s function, not just a migration marker', (phase) => {
  const input = fixture(phase)
  input.catalog.functions = input.catalog.functions.filter((row: { name: string }) => row.name !== (phase === 'pre-migration' ? 'invoke_edge_function_at_et_time' : 'dispatch_work'))
  expect(() => validateSecurityCatalog(input)).toThrow('Catalog functions: missing or unexpected objects')
})

it.skipIf(release.approvedMigrations.length < 2)('rejects a partial approved upgrade in either phase', () => {
  for (const phase of ['pre-migration', 'post-migration'] as const) {
    const input = fixture('post-migration')
    input.phase = phase
    input.history.history.splice(release.baselineCount + 1)
    input.history.functions = convergenceAfter(input.history.history.map(({ version }) => version))
    expect(() => validateSecurityCatalog(input)).toThrow(`exact ${phase} contract`)
  }
})

it.each([release.baselineCount, contract.preMigration.count + 1])('rejects an unapproved pre-migration phase with %i rows', (count) => {
  const input = fixture('pre-migration')
  input.history.history = fixture('post-migration').history.history.slice(0, count)
  input.history.functions = convergenceAfter(input.history.history.map(({ version }) => version))
  expect(() => validateSecurityCatalog(input)).toThrow('exact pre-migration contract')
})

it('rejects source drift in the baseline guard chain', () => {
  const input = fixture('pre-migration')
  const filename = contract.sourceMigrations.find((row: { filename: string }) => row.filename.startsWith('202608')).filename
  input.repositoryFiles.find((row) => row.filename === filename)!.sha256 = '0'.repeat(64)
  expect(() => validateSecurityCatalog(input)).toThrow(`Catalog source migration changed: ${filename}`)
})

it('binds every attested function body to pinned migration SQL', () => {
  const bodies = new Set<string>()
  for (const source of contract.sourceMigrations) {
    const sql = readFileSync(`supabase/migrations/${source.filename}`, 'utf8')
    expect(createHash('sha256').update(sql).digest('hex')).toBe(source.sha256)
    for (const match of sql.matchAll(/\$(\w*)\$([\s\S]*?)\$\1\$/g)) {
      bodies.add(createHash('sha256').update(match[2]).digest('hex'))
    }
  }
  for (const group of [contract.common, ...Object.values(contract.phases), ...Object.values(contract.historicalPhases)] as { functions: { bodySha256: string }[] }[]) {
    for (const fn of group.functions) expect(bodies.has(fn.bodySha256), fn.bodySha256).toBe(true)
  }
})

it.each([
  ['unknown target', (x: ReturnType<typeof fixture>) => { x.projectRef = 'wrong-project' }, 'Unattested production project'],
  ['changed SQL of an applied migration', (x: ReturnType<typeof fixture>) => { x.history.history[release.baselineCount].statementsSha256 = '0'.repeat(64) }, 'Approved production migration attestation failed'],
  ['changed migration file', (x: ReturnType<typeof fixture>) => { x.repositoryFiles[release.baselineCount].sha256 = '0'.repeat(64) }, /Unexpected production migration range or SQL|Catalog source migration changed/],
  ['unknown alias', (x: ReturnType<typeof fixture>) => { x.history.history[0].name = 'unreviewed' }, 'Production migration history diverges'],
  ['reordered history', (x: ReturnType<typeof fixture>) => { x.history.history.reverse() }, 'Production migration attestation failed'],
  ['missing history row', (x: ReturnType<typeof fixture>) => { x.history.history.splice(3, 1) }, 'Production migration attestation failed'],
] as const)('rejects %s', (_name, mutate, error) => {
  const input = fixture('post-migration')
  mutate(input)
  expect(() => validateSecurityCatalog(input)).toThrow(error)
})

it.each([
  ['missing lineup helper', (x: ReturnType<typeof fixture>) => { x.catalog.functions = x.catalog.functions.filter((r: { name: string }) => r.name !== 'lineup_game_started') }, 'Catalog functions: missing'],
  ['changed started-game predicate', (x: ReturnType<typeof fixture>) => { x.catalog.functions.find((r: { name: string }) => r.name === 'lineup_game_started').bodySha256 = createHash('sha256').update('SELECT false').digest('hex') }, 'Catalog functions: unrecognized or changed object private.lineup_game_started'],
  ['removed trigger delegation', (x: ReturnType<typeof fixture>) => { x.catalog.functions.find((r: { name: string }) => r.name === 'sync_roster_linked_state').bodySha256 = '0'.repeat(64) }, 'Catalog functions: unrecognized or changed object private.sync_roster_linked_state'],
  ['changed helper search path', (x: ReturnType<typeof fixture>) => { x.catalog.functions.find((r: { name: string }) => r.name === 'clear_future_unlocked_lineups').config = ['search_path=public, unsafe'] }, 'Catalog functions: unrecognized or changed object private.clear_future_unlocked_lineups'],
  ['cron grant to anon', (x: ReturnType<typeof fixture>) => { x.catalog.functions.find((r: { name: string }) => r.name === 'dispatch_work').anonExecute = true }, 'Catalog functions: unrecognized or changed object public.dispatch_work'],
  ['unknown overload', (x: ReturnType<typeof fixture>) => { x.catalog.functions.push({ ...x.catalog.functions[0], identityArguments: 'unexpected text' }) }, 'Catalog functions: missing or unexpected'],
  ['disabled lifecycle trigger', (x: ReturnType<typeof fixture>) => { x.catalog.triggers.find((r: { name: string }) => r.name === 'sync_roster_linked_state').enabled = 'D' }, 'Catalog triggers: unrecognized or changed object sync_roster_linked_state'],
  ['replica-only lifecycle trigger', (x: ReturnType<typeof fixture>) => { x.catalog.triggers.find((r: { name: string }) => r.name === 'sync_roster_linked_state').enabled = 'R' }, 'Catalog triggers: unrecognized or changed object sync_roster_linked_state'],
  ['conditional lifecycle trigger', (x: ReturnType<typeof fixture>) => { x.catalog.triggers.find((r: { name: string }) => r.name === 'sync_roster_linked_state').definition += ' WHEN (false)' }, 'Catalog triggers: unrecognized or changed object sync_roster_linked_state'],
  ['wrong trigger function', (x: ReturnType<typeof fixture>) => { x.catalog.triggers.find((r: { name: string }) => r.name === 'sync_roster_linked_state').functionName = 'noop' }, 'Catalog triggers: unrecognized or changed object sync_roster_linked_state'],
  ['replica session', (x: ReturnType<typeof fixture>) => { x.catalog.replicationRole = 'replica' }, 'origin triggers'],
  ['missing read-grant observation', (x: ReturnType<typeof fixture>) => { Reflect.deleteProperty(x.catalog, 'serviceRoleMissingReads') }, 'service-role read access'],
  ['missing candidate table', (x: ReturnType<typeof fixture>) => { x.catalog.tables = x.catalog.tables.filter((r: { name: string }) => r.name !== 'edge_invocations') }, 'Catalog tables: missing'],
  ['disabled candidate RLS', (x: ReturnType<typeof fixture>) => { x.catalog.tables.find((r: { name: string }) => r.name === 'edge_invocations').rls = false }, 'Catalog tables: unrecognized or changed object edge_invocations'],
  ['invalid index', (x: ReturnType<typeof fixture>) => { x.catalog.indexes[0].valid = false }, 'Catalog indexes: unrecognized or changed'],
  ['widened waiver policy', (x: ReturnType<typeof fixture>) => { x.catalog.policies[0].using = 'true' }, 'Catalog policies: unrecognized or changed'],
] as const)('fails closed on %s', (_name, mutate, error) => {
  const input = fixture('post-migration')
  mutate(input)
  expect(() => validateSecurityCatalog(input)).toThrow(error)
})

it.each([[], ['--phase=guess'], ['--phase=post-migration', '--phase=pre-migration'],
  ['--phase=post-migration', '--ignore-drift'], ['--phase=pre-migration', '--linked', '--local'],
  ['--phase=post-migration', '--linked', '--allow-probe-cleanup', '--catalog-only'], ['--phase=post-migration', '--allow-probe-cleanup'],
].map((args) => ({ args })))('rejects absent, ambiguous or unrecognized CLI selection: $args', ({ args }) => {
  expect(() => parseCatalogOptions(args)).toThrow(/Exactly one|Unknown or duplicate|applies only to a --linked run/)
})

it('keeps read-only evidence distinct from full readiness and validates links', () => {
  expect(parseCatalogOptions(['--linked', '--phase=pre-migration', '--catalog-only']))
    .toEqual({ phase: 'pre-migration', targets: ['linked'], catalogOnly: true, allowProbeCleanup: false })
  expect(() => validateCatalogTarget({ target: 'linked', linkedRef: 'other', projectRef: release.projectRef })).toThrow('linked ref')
  expect(() => validateCatalogTarget({ target: 'local', linkedRef: release.projectRef, projectRef: release.projectRef })).toThrow('unlinked local')
})

const checkouts: string[] = []
afterEach(() => { for (const dir of checkouts.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** Runs the check in a checkout whose database, hosted or local, holds `input`. */
const runCatalog = (input: ReturnType<typeof fixture>, { linkedRef, databaseUrl, args, signup, version = '3.6.0' }: {
  linkedRef?: string; databaseUrl?: string; args: string[]; signup?: { status: number; body: object }; version?: '2.122.1' | '3.6.0'
}) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pancake-catalog-'))
  checkouts.push(dir)
  copyAttestedMigrations(dir)
  cpSync('supabase/config.toml', path.join(dir, 'supabase/config.toml'))
  mkdirSync(path.join(dir, 'supabase/.temp'))
  if (linkedRef) writeFileSync(path.join(dir, 'supabase/.temp/project-ref'), linkedRef)
  mkdirSync(path.join(dir, 'tests'))
  installSupabaseCli(dir, { version, databaseUrl, answers: [
    { to: 'oldHelperCount', rows: [{ snapshot: input.history }] },
    { to: 'serviceRoleMissingReads', rows: [{ snapshot: input.catalog }] },
    { to: 'DELETE FROM auth.users', rows: [{ id: 'f3b1c8f0-6f5e-4b7c-9d0a-2a1f0c9e7d11' }] },
  ] })
  writeFileSync(path.join(dir, 'history.json'), JSON.stringify(input.history))
  writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify(input.catalog))
  writeFileSync(path.join(dir, 'local-queries'), '')
  writeFileSync(path.join(dir, 'bin/psql'), `#!/bin/sh\nexec "${process.execPath}" "${dir}/bin/psql.cjs" "$@"\n`, { mode: 0o700 })
  writeFileSync(path.join(dir, 'bin/psql.cjs'), `
const fs = require('node:fs'); const sql = fs.readFileSync(0, 'utf8');
if (!sql.includes('BEGIN READ ONLY;') || !sql.trim().endsWith('ROLLBACK;') || !process.argv.includes('--file')) process.exit(97);
fs.appendFileSync('local-queries', 'query\\n');
console.log(fs.readFileSync(sql.includes('oldHelperCount') ? 'history.json' : 'catalog.json', 'utf8'));
`)
  writeFileSync(path.join(dir, 'network.mjs'), signup
    ? `import { appendFileSync } from 'node:fs'
globalThis.fetch = async (url, { body }) => {
  appendFileSync('signups.jsonl', JSON.stringify({ url, ...JSON.parse(body) }) + '\\n')
  return Response.json(${JSON.stringify(signup.body)}, { status: ${signup.status} })
}`
    : 'globalThis.fetch = () => { throw new Error("Read-only catalog must not send signup requests") }')
  const run = spawnSync(process.execPath, ['--import', path.join(dir, 'network.mjs'), path.resolve('tests/e2e/db-security-catalog.mjs'), ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, SUPABASE_PROJECT_REF: release.projectRef, SUPABASE_PROJECT_ID: 'anotherprojectinenvs',
      SUPABASE_URL: 'http://127.0.0.1:54321', E2E_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_standin',
      PATH: path.join(dir, 'bin') + path.delimiter + process.env.PATH },
  })
  const reports = Object.fromEntries(['db-security-catalog-readonly-report.md', 'db-security-catalog-report.md']
    .map((name) => path.join(dir, 'tests', name)).filter((file) => existsSync(file))
    .map((file) => [path.basename(file), readFileSync(file, 'utf8')]))
  const signups = existsSync(path.join(dir, 'signups.jsonl'))
    ? readFileSync(path.join(dir, 'signups.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { url: string; email: string }) : []
  return { run, reports, signups, hosted: hostedQueries(dir),
    localQueries: readFileSync(path.join(dir, 'local-queries'), 'utf8').split('\n').filter(Boolean).length }
}

it.each(['valid-pre', 'wrong-phase', 'wrong-link', 'changed-helper', 'local-post', 'nonlocal-url'] as const)('executes the native read-only entry point: %s', (mode) => {
  const local = mode === 'local-post' || mode === 'nonlocal-url'
  const input = fixture(local ? 'post-migration' : 'pre-migration')
  if (local) for (const row of input.history.history) {
    row.name = files.find((file) => file.filename.startsWith(row.version + '_'))!.filename.slice(row.version.length + 1, -4)
  }
  if (mode === 'changed-helper') input.catalog.functions.find((r: { name: string }) => r.name === 'lineup_game_started').bodySha256 = '0'.repeat(64)
  const phase = mode === 'wrong-phase' || local ? 'post-migration' : 'pre-migration'
  const { run, reports, hosted, localQueries } = runCatalog(input, {
    linkedRef: local ? undefined : mode === 'wrong-link' ? 'other' : release.projectRef,
    databaseUrl: `postgresql://postgres:postgres@${mode === 'nonlocal-url' ? 'db.invalid' : '127.0.0.1'}:54322/postgres`,
    args: [local ? '--local' : '--linked', `--phase=${phase}`, '--catalog-only'],
  })
  expect(run.status, run.stderr).toBe(mode === 'valid-pre' || mode === 'local-post' ? 0 : 1)
  expect(Object.keys(reports)).toEqual(['db-security-catalog-readonly-report.md'])
  const report = reports['db-security-catalog-readonly-report.md']
  expect(report).toContain('no signup probe')
  if (mode === 'wrong-link' || mode === 'nonlocal-url') {
    expect([hosted, localQueries]).toEqual([[], 0])
    expect(report).toContain(mode === 'wrong-link' ? 'linked ref' : 'loopback URL')
  } else {
    expect([hosted.length, localQueries]).toEqual(local ? [0, 2] : [2, 0])
    if (mode === 'wrong-phase') expect(report).toContain('exact post-migration contract')
    if (mode === 'changed-helper') expect(report).toContain('changed object private.lineup_game_started')
  }
})

// A hosted project whose Auth setting drifted accepts the probe's 7-character password and creates its user.
const runLinked = (signup: { status: number; body: object }, args: string[] = [], version?: '2.122.1' | '3.6.0') => {
  const { run, reports, signups, hosted } = runCatalog(fixture('pre-migration'), {
    linkedRef: release.projectRef, args: ['--linked', '--phase=pre-migration', ...args], signup, version })
  return { status: run.status, report: reports['db-security-catalog-report.md'], signups, hosted }
}
const weakPassword = { status: 422, body: { error_code: 'weak_password' } }
const accepted = { status: 200, body: { id: 'f3b1c8f0-6f5e-4b7c-9d0a-2a1f0c9e7d11' } }

it('checks the linked project on CLI 3, consenting only to its two READ ONLY transactions', () => {
  const { status, report, signups, hosted } = runLinked(weakPassword)
  expect(status, report).toBe(0)
  expect(hosted.map(({ project, consent, statement, ran }) => ({ project, consent, ran, readOnly: statement.startsWith('BEGIN READ ONLY;') })))
    .toEqual(Array(2).fill({ project: release.projectRef, consent: 'yes', ran: true, readOnly: true }))
  expect(signups.map(({ url }) => url)).toEqual([`https://${release.projectRef}.supabase.co/auth/v1/signup`])
})

it.each(['2.122.1', '3.6.0'] as const)('leaves an accepted probe user in place and names it without --allow-probe-cleanup (CLI %s)', (version) => {
  const { status, report, signups, hosted } = runLinked(accepted, [], version)
  expect(status).toBe(1)
  expect(hosted.filter(({ statement }) => /delete/i.test(statement))).toEqual([])
  expect(report).toContain(`probe user ${signups[0].email} remains`)
})

it('deletes only the accepted probe user, from the linked project, under --allow-probe-cleanup', () => {
  const { status, report, signups, hosted } = runLinked(accepted, ['--allow-probe-cleanup'])
  expect(status).toBe(1)
  expect(hosted.slice(2)).toEqual([{ project: release.projectRef, consent: 'yes', ran: true,
    statement: `DELETE FROM auth.users WHERE email = '${signups[0].email}' RETURNING id;` }])
  expect(report).toContain('probe user was deleted')
})
