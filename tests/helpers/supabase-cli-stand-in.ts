import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

type HostedQuery = { project: string; consent: 'yes' | 'read-only' | 'none'; statement: string; ran: boolean }

// The refusals repeat what the real CLIs print with nobody at the terminal.
const cli = `
const { appendFileSync, readFileSync } = require('node:fs')
const { version, databaseUrl, answers } = JSON.parse(readFileSync(__dirname + '/supabase.json', 'utf8'))
const args = process.argv.slice(2)
const fail = message => { console.error(message); process.exit(1) }
if (args[0] === '--version') { console.log(version); process.exit() }
if (args[0] === 'status') { console.log(JSON.stringify({ DB_URL: databaseUrl })); process.exit() }
if (args[0] !== 'db' || args[1] !== 'query' || !args.includes('--linked')) fail('Unexpected command: ' + args.join(' '))
if (args.some(arg => arg.startsWith('-- '))) fail('Unrecognized flag')

const asks = !version.startsWith('2.')
const sql = args.at(-1)
const statement = sql.replace(/^(\\s|--.*\\n)+/, '').replace(/\\s+/g, ' ')
const consent = args.includes('--yes') ? 'yes' : args.includes('--read-only') ? 'read-only' : 'none'
const project = args.includes('--project-ref') ? args[args.indexOf('--project-ref') + 1] : process.env.SUPABASE_PROJECT_ID ?? 'the-link'
const keyword = statement.split(' ')[0].toUpperCase()
const refusal = consent === 'read-only' && !asks ? 'Unrecognized flag: --read-only in command supabase db query'
  : consent === 'read-only' && !['SELECT', 'WITH', 'VALUES', 'TABLE', 'SHOW', 'EXPLAIN'].includes(keyword)
    ? '--read-only only allows SELECT, WITH, VALUES, TABLE, SHOW, EXPLAIN statements (found: ' + keyword + ')'
  : consent === 'read-only' && statement.includes('public.current_season_year_et(') ? 'permission denied for function current_season_year_et'
  : consent === 'none' && asks ? "Confirmation required: Run a SQL statement. This run can't ask because it is running in agent mode. Nothing was changed."
  : null
appendFileSync('hosted-queries.jsonl', JSON.stringify({ project, consent, statement, ran: !refusal }) + '\\n')
if (refusal) fail(refusal)
console.log(JSON.stringify({ rows: answers.find(answer => statement.includes(answer.to))?.rows ?? [] }))
`

/** Installs `bin/supabase`, which treats hosted queries as that Supabase CLI release does. */
export const installSupabaseCli = (directory: string, options: {
  version: '2.122.1' | '3.6.0'; databaseUrl?: string; answers: { to: string; rows: unknown[] }[]
}) => {
  mkdirSync(path.join(directory, 'bin'), { recursive: true })
  writeFileSync(path.join(directory, 'bin/supabase.json'), JSON.stringify(options))
  writeFileSync(path.join(directory, 'bin/cli.cjs'), cli)
  writeFileSync(path.join(directory, 'bin/supabase'), `#!/bin/sh\nexec "${process.execPath}" "${directory}/bin/cli.cjs" "$@"\n`, { mode: 0o700 })
  writeFileSync(path.join(directory, 'hosted-queries.jsonl'), '')
}

export const hostedQueries = (directory: string) => readFileSync(path.join(directory, 'hosted-queries.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map(line => JSON.parse(line) as HostedQuery)
