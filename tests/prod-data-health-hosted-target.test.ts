import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { hostedQueries, installSupabaseCli } from './helpers/supabase-cli-stand-in'

const script = path.resolve('tests/e2e/prod-data-source-health.mjs')
const linkedRef = 'standinproductionref'
const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))) })

const healthy = {
  season_year: 2027, nba_games: 1230, final_games: 380, final_games_without_stats: 0, final_missing_stats_rpc: 0,
  games_missing_nba_game_id: 0, players_without_nba_id: 12, players_without_sleeper_id: 40, players: 780, projections: 5200,
  latest_projection_fetch: new Date().toISOString(), open_sync_jobs: 0,
}

async function check({ version = '3.6.0', linked = true, args = [], env = {}, sourceHealth = healthy }: {
  version?: '2.122.1' | '3.6.0'; linked?: boolean; args?: string[]; env?: Record<string, string>; sourceHealth?: Record<string, unknown>
}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'pancake-data-health-'))
  directories.push(directory)
  for (const name of ['tests', 'supabase/.temp']) await mkdir(path.join(directory, name), { recursive: true })
  if (linked) await writeFile(path.join(directory, 'supabase/.temp/project-ref'), `${linkedRef}\n`)
  installSupabaseCli(directory, { version, answers: [
    { to: 'latest_projection_fetch', rows: [sourceHealth] },
    { to: 'AS residue', rows: [{ residue: 0 }] },
    { to: 'RETURNING lock_key', rows: [{ lock_key: -72026062700015 }] },
  ] })
  await writeFile(path.join(directory, 'no-network.mjs'), 'globalThis.fetch = async () => { throw new Error("No network in this test") }')
  const result = spawnSync(process.execPath, ['--import', path.join(directory, 'no-network.mjs'), script, '--linked', ...args], {
    cwd: directory, encoding: 'utf8',
    env: { NODE_ENV: 'test', PATH: path.join(directory, 'bin'), SUPABASE_PROJECT_ID: 'anotherprojectinenvs', SUPABASE_URL: `https://${linkedRef}.supabase.co`, ...env },
  })
  expect(result.stderr).toBe('')
  const report = await readFile(path.join(directory, 'tests/prod-data-source-health-report.md'), 'utf8')
  return {
    report,
    status: Object.fromEntries([...report.matchAll(/^\| (.+?) \| (PASS|BLOCKED) \|/gm)].map(([, requirement, status]) => [requirement, status])),
    queries: hostedQueries(directory).map(({ statement, ...query }) => ({ ...query, verb: statement.split(' ')[0] })),
  }
}

it('reads the linked project on CLI 3 and consents only to the read that --read-only cannot run', async () => {
  const { status, queries } = await check({})
  expect(queries).toEqual([
    { project: linkedRef, consent: 'read-only', verb: 'SELECT', ran: true },
    { project: linkedRef, consent: 'read-only', verb: 'WITH', ran: true },
    { project: linkedRef, consent: 'yes', verb: 'WITH', ran: true },
  ])
  expect(status).toMatchObject({ 'DB source-health aggregates': 'PASS', 'Opt-in CRUD smoke': 'BLOCKED' })
})

it('still reads the linked project on CLI 2.122, which has no --read-only', async () => {
  const { status, queries } = await check({ version: '2.122.1' })
  expect(queries.map(({ project, ran }) => ({ project, ran }))).toEqual(Array(3).fill({ project: linkedRef, ran: true }))
  expect(status['DB source-health aggregates']).toBe('PASS')
})

it('sends no write to the linked project when only E2E_ALLOW_PROD_WRITES is set', async () => {
  const { status, queries } = await check({ env: { E2E_ALLOW_PROD_WRITES: '1' } })
  expect(queries.map(({ verb }) => verb)).toEqual(['SELECT', 'WITH', 'WITH'])
  expect(status['Opt-in CRUD smoke']).toBe('BLOCKED')
})

it('consents to each probe write, and to nothing else, under --allow-prod-writes', async () => {
  const { status, queries } = await check({ args: ['--allow-prod-writes'] })
  expect(queries.slice(3)).toEqual([
    ...['DELETE', 'INSERT', 'UPDATE', 'DELETE'].map(verb => ({ project: linkedRef, consent: 'yes', verb, ran: true })),
    { project: linkedRef, consent: 'read-only', verb: 'SELECT', ran: true },
    { project: linkedRef, consent: 'yes', verb: 'DELETE', ran: true },
  ])
  expect(status['Opt-in CRUD smoke']).toBe('PASS')
})

it('runs no hosted query when no project is linked', async () => {
  const { report, queries } = await check({ linked: false })
  expect(queries).toEqual([])
  expect(report).toContain('No Supabase project is linked')
})

it('blocks DB source-health aggregates when stored players include an uncovered draft year', async () => {
  const { report, status, queries } = await check({ sourceHealth: { ...healthy, drafted_player_years: [2021, 2027] } })
  expect(queries).toHaveLength(3)
  expect(status['DB source-health aggregates']).toBe('BLOCKED')
  expect(report).toContain('drafted players use draft year(s) missing from lib/nba-draft-teams.json: 2027')
})
