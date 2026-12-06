import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { assertLocalDatabaseUrl, assertLocalDatabaseTargets, databaseCommandRecipes, nonDatabaseRecipes, recipeReachesDatabase, recipeViolation, scanDatabaseRecipes } from './db-local-guard.mjs'

test('local database guard accepts loopback PostgreSQL targets', () => {
  for (const value of [
    'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
    'postgres://postgres@localhost:5432/postgres',
    'postgresql://postgres@[::1]:5432/postgres',
    'postgresql://postgres@127.0.0.1:5432/postgres?host=127.0.0.1&HOSTADDR=LOCALHOST',
  ]) assert.ok(assertLocalDatabaseUrl(value, 'SUPABASE_DB_URL', '').hostname)
})

test('local database guard rejects hosted, lookalike, wrong-protocol, and wrong-port targets', () => {
  for (const value of [
    'postgresql://postgres:postgres@db.example.com:5432/postgres',
    'postgresql://postgres:postgres@127.0.0.1.evil.test:5432/postgres',
    'postgresql://localhost@evil.test:5432/postgres',
    'https://127.0.0.1:5432/postgres',
  ]) assert.throws(() => assertLocalDatabaseUrl(value, 'SUPABASE_DB_URL', undefined), /loopback|postgres protocol/, value)
  assert.throws(() => assertLocalDatabaseUrl('', 'SUPABASE_DB_URL', undefined), /required/)
  assert.throws(() => assertLocalDatabaseUrl('postgresql://postgres@127.0.0.1:5432/postgres', 'SUPABASE_DB_URL', '54322'), /port 54322/)
})

test('local database guard rejects query host, hostaddr and service overrides in any spelling', () => {
  for (const value of [
    'postgresql://postgres@127.0.0.1:5432/postgres?host=db.example.invalid',
    'postgresql://postgres@127.0.0.1:5432/postgres?HOST=192.0.2.10',
    'postgresql://postgres@127.0.0.1:5432/postgres?hostaddr=192.0.2.10',
    'postgresql://postgres@127.0.0.1:5432/postgres?host=127.0.0.1&HOST=db.example.invalid',
    'postgresql://postgres@127.0.0.1:5432/postgres?host=127.0.0.1&host=192.0.2.10',
    'postgresql://postgres@127.0.0.1:5432/postgres?service=%20',
    'postgresql://postgres@127.0.0.1:5432/postgres?SERVICE=local',
    'postgresql://postgres@127.0.0.1:5432/postgres?host=%2Fvar%2Frun%2Fpostgresql',
  ]) assert.throws(() => assertLocalDatabaseUrl(value, 'SUPABASE_DB_URL', undefined), /loopback|Unix-socket/, value)
})

test('a Unix-socket form is refused and says so', () => {
  assert.throws(() => assertLocalDatabaseUrl('postgresql:///postgres', 'SUPABASE_DB_URL', undefined), /Unix-socket/)
})

test('unset targets pass and a remote alias is refused', () => {
  assert.deepEqual(assertLocalDatabaseTargets(['SUPABASE_DB_URL', 'DB_URL'], {}), [])
  assert.throws(
    () => assertLocalDatabaseTargets(['SUPABASE_DB_URL', 'DB_URL'], { DB_URL: 'postgresql://postgres:postgres@db.example.com:5432/postgres' }),
    /DB_URL must target a loopback host/,
  )
  assert.throws(
    () => assertLocalDatabaseTargets(['SUPABASE_DB_URL', 'DB_URL'], { DB_URL: 'postgresql://postgres@127.0.0.1:54322/postgres', PANCAKE_TEST_DB_PORT: '54323' }),
    /DB_URL must target port 54323/,
  )
})

test('the guard command accepts variable names, passes when unset, and refuses a remote alias', () => {
  const bare = Object.fromEntries(Object.entries(process.env).filter(([key]) => !['SUPABASE_DB_URL', 'DB_URL', 'PANCAKE_TEST_DB_PORT'].includes(key)))
  const unset = spawnSync(process.execPath, ['scripts/db-local-guard.mjs'], { env: bare, encoding: 'utf8' })
  assert.equal(unset.status, 0)
  assert.match(unset.stdout, /No local database target set/)
  const mismatchedPort = spawnSync(process.execPath, ['scripts/db-local-guard.mjs'], {
    env: { ...bare, SUPABASE_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', PANCAKE_TEST_DB_PORT: '54323' },
    encoding: 'utf8',
  })
  assert.equal(mismatchedPort.status, 1)
  assert.match(mismatchedPort.stderr, /SUPABASE_DB_URL must target port 54323/)
  const alias = spawnSync(process.execPath, ['scripts/db-local-guard.mjs'], {
    env: { ...bare, DB_URL: 'postgresql://postgres:postgres@db.example.com:5432/postgres' },
    encoding: 'utf8',
  })
  assert.equal(alias.status, 1)
  assert.match(alias.stderr, /DB_URL must target a loopback host/)
  const remote = spawnSync(process.execPath, ['scripts/db-local-guard.mjs', 'TEST_DATABASE_URL'], {
    env: { ...bare, TEST_DATABASE_URL: 'postgresql://postgres:postgres@db.example.com:5432/postgres' },
    encoding: 'utf8',
  })
  assert.equal(remote.status, 1)
  assert.match(remote.stderr, /TEST_DATABASE_URL must target a loopback host/)
  const local = spawnSync(process.execPath, ['scripts/db-local-guard.mjs'], {
    env: { ...bare, SUPABASE_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' },
    encoding: 'utf8',
  })
  assert.equal(local.status, 0)
  assert.match(local.stdout, /Local database target accepted: 127\.0\.0\.1:54322/)
})

test('every database-reaching recipe in the repository is guarded', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const scan = scanDatabaseRecipes(pkg.scripts)
  assert.deepEqual(scan.violations, [])
  assert.equal(scan.guarded, scan.database)
  assert.deepEqual(scan.nonDatabaseExceptions, Object.keys(nonDatabaseRecipes))
  assert.deepEqual(scan.databaseCommands, [...databaseCommandRecipes])
  assert.ok(scan.database > 0)
})

test('the inventory flags a test:db node recipe without the guard', () => {
  assert.match(recipeViolation('test:db:x', 'node tests/e2e/x-db.mjs'), /db-local-guard/)
  assert.equal(recipeViolation('test:db:x', 'node scripts/db-local-guard.mjs && node tests/e2e/x-db.mjs'), null)
})

test('the inventory flags a listed database command under another name', () => {
  assert.match(recipeViolation('e2e:dynasty-ranking-rpc', 'node tests/e2e/dynasty-ranking-rpc.mjs'), /db-local-guard/)
  assert.equal(recipeViolation('e2e:dynasty-ranking-rpc', 'node scripts/db-local-guard.mjs && node tests/e2e/dynasty-ranking-rpc.mjs'), null)
})

test('the inventory flags the edge-function runner when it may read the database', () => {
  assert.match(recipeViolation('check:edge-functions', 'node scripts/check-edge-functions.mjs'), /db-local-guard/)
  assert.equal(recipeViolation('check:edge-functions', 'node scripts/db-local-guard.mjs && node scripts/check-edge-functions.mjs'), null)
})

test('the non-database exception passes without the guard and stale exceptions are reported', () => {
  assert.equal(recipeViolation('test:db', ['npm', 'run', 'test:db:x'].join(' ')), null)
  const scripts = {
    'test:db': `node scripts/db-local-guard.mjs && ${['npm', 'run', 'test:db:x'].join(' ')}`,
    'test:db:x': 'node tests/e2e/x-db.mjs',
    'e2e:dynasty-ranking-rpc': 'node scripts/db-local-guard.mjs && node tests/e2e/dynasty-ranking-rpc.mjs',
  }
  const scan = scanDatabaseRecipes(scripts)
  assert.ok(scan.staleExceptions.some((line) => line.includes('test:db:integration')))
  assert.ok(scan.staleExceptions.some((line) => line.includes('test:db:') && line.includes('guarded')))
  assert.ok(scan.violations.some((line) => line.includes('test:db:x')))
})

test('recipe check flags every reaching form without the guard and accepts it with the guard', () => {
  const forms = [
    ['plain psql', 'psql "$SUPABASE_DB_URL" -f tests/db/example.sql'],
    ['deno -A', 'deno run -A tests/db/example.mts'],
    ['deno --allow-all', 'deno test --allow-all tests/db/example.mts'],
    ['deno --allow-run=sh', 'deno run --allow-run=sh tests/db/example.mts'],
    ['deno .mts file', 'deno test tests/db/example.mts'],
  ]
  for (const [label, command] of forms) {
    assert.ok(recipeReachesDatabase(command), label)
    assert.match(recipeViolation('test:db:example', command), /db-local-guard/, label)
  }
  for (const command of ['psql "$SUPABASE_DB_URL" -f tests/db/example.sql', 'deno test tests/db/example.mts']) {
    assert.equal(recipeViolation('test:db:example', `node scripts/db-local-guard.mjs && ${command}`), null)
  }
  assert.match(recipeViolation('test:db:example', 'node scripts/db-local-guard.mjs && deno run -A tests/db/example.mts'), /deno -A/)
  assert.match(recipeViolation('test:db:example', 'node scripts/db-local-guard.mjs && deno test --allow-all tests/db/example.mts'), /deno -A/)
  assert.match(recipeViolation('test:db:example', 'node scripts/db-local-guard.mjs && deno run --allow-run=sh tests/db/example.mts'), /--allow-run/)
})

test('recipe check accepts the explicit broad-permission exception map', () => {
  assert.equal(recipeViolation('test:db:r6-tipoff-matrix', 'node scripts/db-local-guard.mjs && deno run -A tests/db/r6-tipoff-matrix.mts'), null)
  assert.equal(recipeViolation('test:db:autoset-tipoff-integration', 'node scripts/db-local-guard.mjs && deno test --allow-env --allow-read --allow-net=127.0.0.1 --allow-run=psql tests/db/autoset-tipoff-integration.mts'), null)
  assert.match(recipeViolation('test:db:example', 'node scripts/db-local-guard.mjs && deno run --allow-net=db.example.invalid tests/db/example.mts'), /non-loopback/)
})

test('two real guarded recipes refuse a reserved remote host before psql or deno runs', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  for (const name of ['test:db:league-history', 'test:db:r6-tipoff-matrix']) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'db-local-guard-'))
    try {
      const bin = path.join(directory, 'bin')
      const marker = path.join(directory, 'reached')
      await mkdir(bin)
      for (const executable of ['psql', 'deno']) {
        await writeFile(path.join(bin, executable), '#!/bin/sh\ntouch "$MARKER"\nexit 0\n', { mode: 0o755 })
      }
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !['DB_URL', 'PANCAKE_TEST_DB_PORT'].includes(key)))
      Object.assign(env, {
        SUPABASE_DB_URL: 'postgresql://postgres@db.example.invalid:5432/postgres',
        PATH: `${bin}:${process.env.PATH}`,
        MARKER: marker,
      })
      const result = spawnSync('sh', ['-c', pkg.scripts[name]], { env, encoding: 'utf8' })
      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /must target a loopback host/, name)
      assert.equal(existsSync(marker), false, `${name} reached psql or deno`)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
})

test('trade-hold model replay requires the local database guard', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.match(pkg.scripts['test:db:trade-hold-model-replay'], /^node scripts\/db-local-guard\.mjs && /)
})
