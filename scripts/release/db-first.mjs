import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs, stripVTControlCharacters } from 'node:util'
import { changedFunctions, configuredFunctions } from './steps/changed-functions.mjs'
import { fullSha, requireValue } from './steps/runtime.mjs'

const project = 'ceeytbfmwsnzalxlkalc'
const target = `--remote=${project}`
const ledger = 'select version from supabase_migrations.schema_migrations order by version'
const healthy = `select not exists (select from public.edge_invocations
  where queued_at >= now() - interval '15 minutes'
  and (status_code not between 200 and 299 or error_message is not null
    or worker_status = 'failed' or (status_code is null and reconciled_at is not null))) as ok`

function run(bin, args, cwd) {
  const result = spawnSync(bin, args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  // A CLI failure can echo query text, connection details or returned data.
  requireValue(!result.error && result.status === 0, `${bin} ${args.slice(0, 2).join(' ')} failed (${result.error?.name ?? result.signal ?? result.status})`)
  return { stdout: result.stdout, stderr: result.stderr }
}

function json(text) {
  try { return JSON.parse(text) } catch { throw new Error('Invalid CLI JSON') }
}

function same(actual, expected, message) {
  requireValue(JSON.stringify(actual) === JSON.stringify(expected), message)
}

export function checkDryRun({ stdout, stderr }, migration) {
  const output = stripVTControlCharacters(`${stdout}\n${stderr}`)
  const files = output.match(/\S+\.sql\b/gi) ?? []
  same(files, migration ? [migration] : [], 'Unexpected dry-run migration list')
  const current = output.includes('Remote database is up to date')
  requireValue(migration ? !current && /Would push (?:these|the following) migrations:/i.test(output) : current,
    'Unrecognized dry-run result')
}

function stage({ commit, migration, edge }, directory) {
  const git = (...args) => run('git', args).stdout.trim()
  requireValue(fullSha(commit), 'Expected a full commit SHA')
  git('merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main')
  const changed = git('diff', '--name-only', `${commit}^`, commit, '--', 'supabase').split('\n')
  same(changed.filter(file => file.startsWith('supabase/migrations/')), [`supabase/migrations/${migration}`], 'Expected one migration in release commit')
  const archive = path.join(directory, 'candidate.tar')
  git('archive', '--format=tar', `--output=${archive}`, commit, 'supabase/config.toml', 'supabase/migrations', 'supabase/functions')
  run('tar', ['-xf', archive], directory)
  const config = readFileSync(path.join(directory, 'supabase/config.toml'), 'utf8')
  const sources = {}
  for (const file of git('ls-tree', '-r', '--name-only', commit, 'supabase/functions').split('\n')) {
    if (file.endsWith('.ts') && !file.endsWith('.test.ts')) sources[file] = readFileSync(path.join(directory, file), 'utf8')
  }
  const configured = configuredFunctions(config)
  const required = new Map(edge.map(slug => [slug, []]))
  for (const file of changed.filter(file => file in sources)) {
    for (const slug of changedFunctions([file], sources, configured)) {
      if (required.has(slug)) required.get(slug).push(file)
    }
  }
  for (const slug of edge) {
    requireValue(required.get(slug).length && new RegExp(`^\\[functions\\.${slug}\\]\\s+verify_jwt = false$`, 'm').test(config), `Not a changed JWT-disabled function: ${slug}`)
  }
  const files = readdirSync(path.join(directory, 'supabase/migrations')).filter(file => file.endsWith('.sql')).sort()
  const versions = files.map(file => file.split('_')[0])
  requireValue(files.at(-1) === migration && new Set(versions).size === files.length, 'Expected unique versions ending at approved migration')
  return { versions, required }
}

const roles = ['anon', 'authenticated', 'service_role']

function catalogCheck({ signature, execute }) {
  requireValue(/^(public|private)\.[a-z_][a-z0-9_]*\([a-z0-9_, \[\]]*\)$/.test(signature) && Array.isArray(execute)
    && execute.every(role => roles.includes(role)), 'Invalid function signature or execute roles')
  const grants = roles.map(role => `has_function_privilege('${role}', p.oid, 'EXECUTE') = ${execute.includes(role)}`)
  return `select (${grants.join(' and ')}) as ok from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname || '.' || p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')' = '${signature}'`
}

function download(cli, directory, slug, phase, required = []) {
  const root = path.join(directory, phase, slug)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  cli(['functions', 'download', slug, '--project-ref', project, '--workdir', root], root)
  const functions = path.join(root, 'supabase/functions')
  const files = []
  for (const entry of readdirSync(functions, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue
    requireValue(entry.isFile(), 'Unexpected Edge download entry')
    const file = path.join(entry.parentPath, entry.name)
    const relative = path.relative(root, file)
    const bytes = readFileSync(file)
    requireValue(bytes.length > 0, `Empty Edge file: ${relative}`)
    if (phase === 'readback') requireValue(bytes.equals(readFileSync(path.join(directory, relative))), `Edge mismatch: ${relative}`)
    files.push(relative)
  }
  requireValue(files.includes(`supabase/functions/${slug}/index.ts`), `Missing ${slug} entry point`)
  for (const file of required) requireValue(files.includes(file), `Edge readback missing ${file}`)
  return files.length
}

// The directory is a new private archive for this attempt, not a linked checkout.
export function release(plan, output, apply, execute = run, log = console.log) {
  const { migration, edge, checks, functions } = plan
  requireValue(/^\d{14}_[\w-]+\.sql$/.test(migration), 'Expected one migration filename')
  requireValue(Array.isArray(edge) && edge.every(name => typeof name === 'string' && /^[a-z][a-z0-9-]*$/.test(name)) && new Set(edge).size === edge.length, 'Invalid Edge list')
  requireValue(Array.isArray(checks) && checks.length && checks.every(sql => typeof sql === 'string' && /^select\s+[^;]+$/i.test(sql)), 'Supply single SELECT checks without semicolons')
  requireValue(Array.isArray(functions), 'List the affected SQL functions')
  const assertions = [...functions.map(catalogCheck), ...checks]
  const directory = path.resolve(output)
  mkdirSync(directory, { mode: 0o700 })
  const { versions, required } = stage(plan, directory)
  const cli = (args, cwd = directory) => execute('supabase', args, cwd)
  const rows = query => {
    const result = json(cli(['db', 'query', target, '--read-only', '--agent=no', '-o', 'json', query]).stdout)
    const data = Array.isArray(result) ? result : result?.rows
    requireValue(Array.isArray(data), 'Expected query rows')
    return data
  }
  const verifyLedger = pending => {
    same(rows(ledger).map(row => row.version), pending ? versions.slice(0, -1) : versions, 'Unexpected migration ledger')
    checkDryRun(cli(['db', 'push', target, '--skip-vault', '--dry-run']), pending ? migration : null)
    log(`Verified ledger and dry run: ${pending ? migration : 'up to date'}`)
  }
  const metadata = slug => {
    const list = json(cli(['functions', 'list', '--project-ref', project, '-o', 'json']).stdout)
    const matches = list.filter(row => row.slug === slug)
    const row = matches[0]
    requireValue(matches.length === 1 && row.status === 'ACTIVE' && row.verify_jwt === false && Number.isInteger(row.version), `Unexpected Edge metadata: ${slug}`)
    return row
  }
  verifyLedger(true)
  const backups = new Map()
  for (const slug of edge) {
    const before = metadata(slug)
    const count = download(cli, directory, slug, 'backup')
    writeFileSync(path.join(directory, 'backup', slug, 'metadata.json'), JSON.stringify(before))
    backups.set(slug, before.version)
    log(`Backed up ${slug} v${before.version}: ${count} files`)
  }
  if (!apply) return log('Plan only. No writes to Supabase.')
  if (edge.length) verifyLedger(true)
  log(`Applying ${migration}`)
  cli(['db', 'push', target, '--skip-vault', '--yes'])
  verifyLedger(false)
  for (const [index, query] of assertions.entries()) same(rows(query), [{ ok: true }], `Database check ${index + 1} failed`)
  log(`Passed ${assertions.length} database checks`)
  for (const slug of edge) {
    const version = backups.get(slug)
    requireValue(metadata(slug).version === version, `${slug} changed after backup`)
    log(`Deploying ${slug}`)
    cli(['functions', 'deploy', slug, '--project-ref', project, '--no-verify-jwt', '--use-api', '--yes'])
    const after = metadata(slug)
    requireValue(after.version > version, `No new version for ${slug}`)
    const count = download(cli, directory, slug, 'readback', required.get(slug))
    same(rows(healthy), [{ ok: true }], 'Recent Edge invocation errors')
    log(`Verified ${slug} v${after.version}: ${count} files match, no recent invocation errors`)
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { plan: { type: 'string' }, output: { type: 'string' }, apply: { type: 'boolean' } } })
    requireValue(values.plan && values.output, 'Usage: node scripts/release/db-first.mjs --plan plan.json --output new-directory [--apply]')
    release(json(readFileSync(values.plan, 'utf8')), values.output, values.apply)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
