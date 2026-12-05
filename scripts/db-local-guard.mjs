#!/usr/bin/env node
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const loopback = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const loopbackNet = new Set(['127.0.0.1', 'localhost', '0.0.0.0'])
const databaseFile = /(?:^|[\s"'=(])(?:tests\/db|supabase\/tests\/db)\/[^\s"'`;&|)]+\.(?:ts|mts|mjs|sh)\b/
const databaseRunner = /\b(?:node|deno|npx|bun|sh|bash)\b/
const guardPrefix = 'node scripts/db-local-guard.mjs &&'
const denoAllowedRuns = new Set(['psql', 'pg_dump', 'pg_restore', 'supabase'])
const denoBroadExceptions = {
  'test:db:live-ingestion-clock': 'pre-existing recipe runs a nested deno fixture through --allow-run=deno',
  'test:db:pre-tipoff-resume': 'pre-existing recipe runs a nested deno fixture through --allow-run=deno',
  'test:db:notif-crash-windows': 'pre-existing recipe runs a nested deno fixture through --allow-run=deno',
  'evidence:db:notif-pause-resume': 'pre-existing recipe inspects its local container through --allow-run=docker',
  'test:db:server-trade-activation': 'pre-existing recipe runs deno test with -A',
  'test:db:r6-tipoff-matrix': 'pre-existing recipe runs deno run with -A',
  'test:db:r7-worker-tipoff': 'pre-existing recipe runs deno run with -A',
}
export const nonDatabaseRecipes = {
  'test:db': 'chains only guarded database scripts',
  'test:db:integration': 'chains only guarded database scripts',
}
export const databaseCommandRecipes = new Set([
  'e2e:dynasty-ranking-rpc',
  'security:db-catalog',
  'generate:database-types',
  'check:database-types',
  'check:edge-functions',
  'check:db-function-catalog',
  'generate:db-function-catalog',
  'regenerate:attestations',
  'seed:db:league-history',
  'e2e:seed',
  'verify:launch',
  'verify:doctor',
  'verify:cleanup',
  'verify:run',
  'verify:offline',
  'verify:capture',
  'verify:enrich',
  'e2e:timeline',
  'e2e:players-notification-scroll',
  'e2e:notification-collapsed-tap',
  'evidence:ui:draft-timer',
])

const socketMessage = (name) => `${name} must target a loopback host over TCP; Unix-socket and service connections are not supported`
const stripPort = (value) => {
  const host = value.trim().toLowerCase()
  if (host.startsWith('[')) return host.replace(/\](?::\d+)$/, ']')
  if ((host.match(/:/g) ?? []).length === 1) return host.replace(/:\d+$/, '')
  return host
}
const assertQueryTargets = (target, name) => {
  for (const [key, value] of target.searchParams.entries()) {
    const parameter = key.toLowerCase()
    if (parameter === 'service') throw new Error(socketMessage(name))
    if (parameter !== 'host' && parameter !== 'hostaddr') continue
    const hosts = value.split(',').map(stripPort)
    if (hosts.length === 0 || hosts.some((host) => !loopback.has(host))) throw new Error(socketMessage(name))
  }
}

export function assertLocalDatabaseUrl(value, name = 'SUPABASE_DB_URL', expectedPort = process.env.PANCAKE_TEST_DB_PORT) {
  assert.ok(value, `${name} is required`)
  const target = new URL(value)
  assert.ok(['postgres:', 'postgresql:'].includes(target.protocol), `${name} must use the postgres protocol`)
  assert.ok(loopback.has(stripPort(target.hostname)), socketMessage(name))
  assertQueryTargets(target, name)
  if (expectedPort) assert.equal(target.port || '5432', expectedPort, `${name} must target port ${expectedPort}`)
  return target
}

export function assertLocalDatabaseTargets(names = ['SUPABASE_DB_URL', 'DB_URL'], env = process.env) {
  const targets = []
  for (const name of names) {
    const value = env[name]
    if (value) targets.push(assertLocalDatabaseUrl(value, name, env.PANCAKE_TEST_DB_PORT))
  }
  return targets
}

export function recipeReachesDatabase(command) {
  if (/\b(?:psql|pg_dump|pg_restore)\b/.test(command)) return true
  if (/\b(?:SUPABASE_DB_URL|DB_URL)\b/.test(command)) return true
  if (/\bdeno\b/.test(command) && (/(?:^|\s)(?:-A|--allow-all)(?=\s|$)/.test(command) || /--allow-(?:run|net)\b/.test(command))) return true
  return databaseRunner.test(command) && databaseFile.test(command)
}

export function recipeViolation(name, command) {
  const inventoried = (/^(?:test|evidence):db/.test(name) || databaseCommandRecipes.has(name)) && !(name in nonDatabaseRecipes)
  if (!inventoried) return null
  if (!recipeReachesDatabase(command) && !command.startsWith(guardPrefix)) {
    return `${name}: database recipe must start with node scripts/db-local-guard.mjs`
  }
  if (!command.startsWith(guardPrefix)) return `${name}: database recipe must start with node scripts/db-local-guard.mjs before psql, pg_dump, pg_restore or a database test`
  if (!recipeReachesDatabase(command)) return null
  if (!/\bdeno\b/.test(command) || name in denoBroadExceptions) return null
  if (/(?:^|\s)(?:-A|--allow-all)(?=\s|$)/.test(command)) return `${name}: deno -A grants every permission`
  for (const match of command.matchAll(/--allow-run(?:=|\s+)([^\s"'&|;]+)/g)) {
    const granted = match[1].split(',').filter((executable) => !denoAllowedRuns.has(executable))
    if (granted.length > 0) return `${name}: --allow-run grants ${granted.join(', ')} beyond psql, pg_dump, pg_restore or supabase`
  }
  if (/--allow-run(?=\s|$)/.test(command)) return `${name}: --allow-run grants every executable`
  const net = command.match(/--allow-net(?:=([^\s"'&|;]+))?/)
  if (!net) return null
  if (!net[1]) return `${name}: --allow-net permits every host`
  if (!net[1].split(',').every((host) => loopbackNet.has(host.split(':')[0]))) return `${name}: --allow-net permits a non-loopback host`
  return null
}

export const scanDatabaseRecipes = (scripts) => {
  const entries = Object.entries(scripts)
  const named = entries.filter(([name]) => /^(?:test|evidence):db/.test(name))
  const database = [
    ...named.filter(([name]) => !(name in nonDatabaseRecipes)),
    ...entries.filter(([name]) => databaseCommandRecipes.has(name)),
  ]
  const staleExceptions = [
    ...Object.keys(nonDatabaseRecipes).flatMap((name) => {
      if (!(name in scripts)) return [`${name}: listed non-database recipe is missing`]
      return scripts[name].startsWith(guardPrefix) ? [`${name}: listed non-database recipe is guarded`] : []
    }),
    ...[...databaseCommandRecipes].flatMap((name) =>
      name in scripts ? [] : [`${name}: listed database command is missing`]),
  ]
  return {
    total: entries.length,
    named: named.length,
    database: database.length,
    reaching: database.length,
    guarded: database.filter(([, command]) => command.startsWith(guardPrefix)).length,
    nonDatabaseExceptions: Object.keys(nonDatabaseRecipes),
    databaseCommands: [...databaseCommandRecipes],
    denoExceptions: Object.keys(denoBroadExceptions).length,
    staleExceptions,
    stale: staleExceptions,
    violations: database.map(([name, command]) => recipeViolation(name, command)).filter(Boolean),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const names = process.argv.slice(2)
  try {
    const targets = assertLocalDatabaseTargets(names.length ? names : undefined)
    if (!targets.length) console.log('No local database target set')
    for (const target of targets) console.log(`Local database target accepted: ${target.hostname}:${target.port || '5432'}`)
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
