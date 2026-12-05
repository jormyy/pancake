import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { maskSqlNonCode } from '../check-db-function-sources.mjs'

const MESSAGE = 'retention never deletes private.trade_offer_requests or official statistics and history'
const RETENTION_WORKER = /^private\.(?:retain_|run_retention$)/
const PROTECTED_TABLES = ['trade_offer_requests', 'player_game_stats', 'player_season_averages', 'nba_games', 'matchups', 'standings', 'league_seasons']
const PROTECTED_DELETE = new RegExp(`\\bDELETE\\s+FROM\\s+(?:ONLY\\s+)?(?:(?:public|private|analytics)\\.)?(?:${PROTECTED_TABLES.join('|')})\\b`, 'gi')
const RECEIPT_DELETE = /\bDELETE\s+FROM\s+(?:ONLY\s+)?(?:private\.)?trade_offer_requests\b/i

const lineAt = (source, index) => source.slice(0, index).split('\n').length

const failure = (key, line, statement) => `${key} line ${line} '${statement.trim()}': ${MESSAGE}`

export const protectedHistoryFailures = (input) => {
  const { definitions } = input
  const migrations = input.migrations ?? []
  const failures = []
  for (const [key, definition] of definitions) {
    const name = key.replace(/\(.*$/, '')
    if (!RETENTION_WORKER.test(name) && !/trade_offer_requests/i.test(definition)) continue
    const code = maskSqlNonCode(definition, { dollarQuotes: false })
    const receipt = RECEIPT_DELETE.exec(code)
    if (receipt) failures.push(failure(key, lineAt(code, receipt.index), code.slice(receipt.index).split('\n')[0]))
    if (!RETENTION_WORKER.test(name)) continue
    for (const match of code.matchAll(PROTECTED_DELETE)) {
      if (RECEIPT_DELETE.test(match[0])) continue
      failures.push(failure(key, lineAt(code, match.index), code.slice(match.index).split('\n')[0]))
    }
  }
  for (const [file, source] of migrations) {
    if (!/trade_offer_requests/i.test(source)) continue
    const code = maskSqlNonCode(source, { dollarQuotes: false })
    for (const match of code.matchAll(new RegExp(RECEIPT_DELETE.source, 'gi'))) {
      failures.push(`${file}:${lineAt(code, match.index)}: ${MESSAGE}`)
    }
  }
  return failures
}

export default async function protectedHistory({ definitions }) {
  const directory = path.join(process.cwd(), 'supabase/migrations')
  const files = await readdir(directory).catch(() => [])
  const migrations = await Promise.all(files.filter((file) => /^\d+_.+\.sql$/.test(file)).sort()
    .map(async (file) => [file, await readFile(path.join(directory, file), 'utf8')]))
  return protectedHistoryFailures({ definitions, migrations })
}
