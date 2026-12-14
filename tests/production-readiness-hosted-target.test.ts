import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'

const script = path.resolve('tests/e2e/production-readiness.mjs')
const linkedRef = 'standinproductionref'
const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))) })

// Acts as Supabase CLI 3 does with nobody at the terminal: no target means the local stack,
// SUPABASE_PROJECT_ID outranks the link, and a hosted query needs consent.
const cli = `
const { appendFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('3.6.0'); process.exit() }
const named = args.includes('--project-ref') ? args[args.indexOf('--project-ref') + 1] : process.env.SUPABASE_PROJECT_ID
const project = args[0] === 'db' && !args.includes('--linked') ? 'local' : named
appendFileSync('commands.jsonl', JSON.stringify({ command: args.slice(0, 2).join(' '), project }) + '\\n')
if (args[1] === 'query' && !args.includes('--yes')) { console.error('Confirmation required: rerun with --yes'); process.exit(1) }
const rows = {
  'secrets list': [{ name: 'SUPABASE_SECRET_KEYS' }, { name: 'PANCAKE_EDGE_INTERNAL_TOKEN' }],
  'projects api-keys': [{ type: 'publishable', name: 'default' }, { type: 'secret', name: 'default' }],
  'db query': [Object.fromEntries(['token_configured', 'reads_vault_token', 'sets_internal_header', 'omits_hardcoded_project_ref', 'omits_authorization_header', 'omits_service_role_key', 'fails_closed_without_token', 'fails_closed_without_base_url'].map(name => [name, true]))],
}[args.slice(0, 2).join(' ')]
if (rows) console.log(JSON.stringify(args.includes('--agent=no') || args[0] !== 'db' ? rows : { rows }))
`

async function check({ linked }: { linked: boolean }) {
  const directory = await mkdtemp(path.join(tmpdir(), 'pancake-readiness-'))
  directories.push(directory)
  for (const name of ['bin', 'tests', 'supabase/functions', 'supabase/.temp']) await mkdir(path.join(directory, name), { recursive: true })
  await writeFile(path.join(directory, 'supabase/config.toml'), '')
  if (linked) await writeFile(path.join(directory, 'supabase/.temp/project-ref'), `${linkedRef}\n`)
  await writeFile(path.join(directory, 'commands.jsonl'), '')
  await writeFile(path.join(directory, 'bin/cli.cjs'), cli)
  await writeFile(path.join(directory, 'bin/supabase'), `#!/bin/sh\nexec "${process.execPath}" "${directory}/bin/cli.cjs" "$@"\n`, { mode: 0o700 })
  // The PATH holds only the stand-in, so the check finds no real CLI, and no keychain token to call the hosted API with.
  const result = spawnSync(process.execPath, [script], {
    cwd: directory, encoding: 'utf8', env: { NODE_ENV: 'test', PATH: path.join(directory, 'bin'), SUPABASE_PROJECT_ID: 'anotherprojectinenvs' },
  })
  const report = await readFile(path.join(directory, 'tests/production-readiness-report.md'), 'utf8')
  return {
    result,
    status: Object.fromEntries([...report.matchAll(/^\| (.+?) \| (PASS|BLOCKED) \|/gm)].map(([, requirement, status]) => [requirement, status])),
    commands: (await readFile(path.join(directory, 'commands.jsonl'), 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line) as { command: string; project: string }),
  }
}

const hostedRows = [
  'Hosted Edge secret-key dictionary present', 'Hosted Edge internal token present', 'Supabase API-key metadata readable',
  'Linked Supabase DB query access', 'DB cron Edge internal token configured', 'Linked Supabase migration dry-run',
]

it('reads every hosted row from the linked project, unattended', async () => {
  const { status, commands } = await check({ linked: true })
  expect(commands.map(({ command }) => command).sort()).toEqual(['db push', 'db query', 'db query', 'projects api-keys', 'secrets list'])
  expect(new Set(commands.map(({ project }) => project))).toEqual(new Set([linkedRef]))
  expect(hostedRows.map(row => [row, status[row]])).toEqual(hostedRows.map(row => [row, 'PASS']))
})

it('blocks every hosted row without running a hosted command when no project is linked', async () => {
  const { result, status, commands } = await check({ linked: false })
  expect(result.status).toBe(1)
  expect(commands).toEqual([])
  expect(hostedRows.map(row => [row, status[row]])).toEqual(hostedRows.map(row => [row, 'BLOCKED']))
})
