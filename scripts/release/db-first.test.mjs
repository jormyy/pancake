import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { checkDryRun, release } from './db-first.mjs'

// RELEASE-DB.md: the trade attention rollout needs the database before process-trades and api.
const migration = '20270115070000_trade_attention_notifs_and_league_id.sql'
const previous = '20270115060000_players_window_speed.sql'
const edge = ['process-trades', 'api']
const plan = {
  migration, edge,
  functions: [{ signature: 'private.notif_is_stale(text, jsonb)', execute: [] }],
  checks: ["select exists (select from public.notif_event_catalog where event_type = 'trade_needs_attention') as ok"],
}
const root = process.cwd()
const scratch = mkdtempSync(path.join(tmpdir(), 'db-first-'))
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const dryRun = { stdout: '', stderr: `Would push these migrations:\n • ${migration}\n` }

before(() => {
  process.chdir(scratch)
  git('init', '-q')
  const commit = () => {
    git('add', 'supabase')
    git('-c', 'user.name=Release Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Release fixture')
  }
  mkdirSync('supabase/migrations', { recursive: true })
  const copy = file => copyFileSync(path.join(root, file), file)
  copy(`supabase/migrations/${previous}`)
  commit()
  copy(`supabase/migrations/${migration}`)
  writeFileSync('supabase/config.toml', edge.map(slug => `[functions.${slug}]\nverify_jwt = false\n`).join('\n'))
  for (const slug of edge) {
    mkdirSync(`supabase/functions/${slug}`, { recursive: true })
    copy(`supabase/functions/${slug}/index.ts`)
  }
  commit()
  plan.commit = git('rev-parse', 'HEAD')
  git('update-ref', 'refs/remotes/origin/main', plan.commit)
  writeFileSync('supabase/migrations/' + migration, '')
})

after(() => {
  process.chdir(root)
  rmSync(scratch, { recursive: true, force: true })
})

function rehearsal(t, fault) {
  const calls = []
  const deployed = new Set()
  let pushed = false
  const execute = (bin, args, cwd) => {
    assert.equal(bin, 'supabase')
    const [group, command, slug] = args
    calls.push(args)
    const respond = value => ({ stdout: JSON.stringify(value), stderr: '' })
    if (group === 'db') {
      assert.equal(slug, '--remote=ceeytbfmwsnzalxlkalc')
      if (command === 'push') {
        assert.ok(args.includes('--skip-vault'))
        if (args.includes('--dry-run')) return pushed ? { stdout: 'Remote database is up to date.', stderr: '' } : dryRun
        assert.ok(args.includes('--yes'))
        assert.deepEqual(readFileSync(path.join(cwd, 'supabase/migrations', migration)), readFileSync(path.join(root, 'supabase/migrations', migration)))
        pushed = true
        return respond(null)
      }
      assert.equal(command, 'query')
      assert.ok(args.includes('--read-only') && !args.includes('--yes'))
      const sql = args.at(-1)
      if (sql.includes('schema_migrations')) {
        const versions = fault === 'ledger' ? [] : ['20270115060000']
        if (pushed) versions.push('20270115070000')
        return respond(versions.map(version => ({ version })))
      }
      return respond([{ ok: !fault || !sql.includes(fault) }])
    }
    assert.equal(args[args.indexOf('--project-ref') + 1], 'ceeytbfmwsnzalxlkalc')
    if (command === 'list') return respond(edge.map((name, i) => ({ slug: name, status: 'ACTIVE', verify_jwt: false, version: [69, 117][i] + Number(deployed.has(name)) })))
    if (command === 'download') {
      const file = `supabase/functions/${slug}/index.ts`
      mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true })
      copyFileSync(path.join(root, file), path.join(cwd, file))
      if (fault === 'bytes' && deployed.has(slug)) writeFileSync(path.join(cwd, file), readFileSync(path.join(root, 'supabase/functions/api/index.ts')))
    } else {
      assert.equal(command, 'deploy')
      assert.ok(args.includes('--no-verify-jwt') && args.includes('--use-api') && args.includes('--yes'))
      deployed.add(slug)
    }
    return respond(null)
  }
  const run = (apply = true) => release(plan, path.join(scratch, t.name), apply, execute, line => t.diagnostic(line))
  return { calls, run, deployed }
}

test('accept the CLI 3 stderr plan but reject missing, repeated or extra migrations on either stream', () => {
  checkDryRun(dryRun, migration)
  for (const stdout of [migration, previous, '99_unapproved.sql']) assert.throws(() => checkDryRun({ ...dryRun, stdout }, migration))
  assert.throws(() => checkDryRun({ stdout: '', stderr: '' }, migration))
})

test('plan only backs up both workers without approving a write', t => {
  const { run, calls } = rehearsal(t)
  run(false)
  assert.equal(calls.some(args => args.includes('--yes')), false)
  assert.deepEqual(calls.filter(args => args[1] === 'download').map(args => args[2]), edge)
})

test('roll out archived SQL, verify grants and data, then verify each worker before the next', t => {
  const { run, calls } = rehearsal(t)
  run()
  const actions = calls.map(args => {
    if (args[1] === 'query') {
      const sql = args.at(-1)
      if (sql.includes('pg_proc') && sql.includes('has_function_privilege')) return 'grants'
      if (sql === plan.checks[0]) return 'data'
      return sql.includes('edge_invocations') ? 'health' : 'ledger'
    }
    if (args[1] === 'push') return args.includes('--dry-run') ? 'plan' : 'apply'
    return `${args[1]} ${args[2]}`
  }).filter(action => !action.startsWith('list '))
  assert.deepEqual(actions, ['ledger', 'plan', 'download process-trades', 'download api', 'ledger', 'plan', 'apply', 'ledger', 'plan', 'grants', 'data',
    'deploy process-trades', 'download process-trades', 'health', 'deploy api', 'download api', 'health'])
})

for (const { fault, message, expected } of [
  { fault: 'ledger', message: /ledger/, expected: [] },
  { fault: 'has_function_privilege', message: /check 1/, expected: [] },
  { fault: 'notif_event_catalog', message: /check 2/, expected: [] },
  { fault: 'bytes', message: /Edge mismatch/, expected: ['process-trades'] },
  { fault: 'edge_invocations', message: /invocation errors/, expected: ['process-trades'] },
]) test(`stop the release at ${fault}`, t => {
  const { calls, run, deployed } = rehearsal(t, fault)
  assert.throws(() => run(), message)
  assert.deepEqual([...deployed], expected)
  if (fault === 'ledger') assert.equal(calls.length, 1)
})
