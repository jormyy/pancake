import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { functionLifecycleEventsInSource, maskSqlNonCode } from '../check-db-function-sources.mjs'

const ACTIVATOR = 'private.activate_league_roster_policy'
const MESSAGE = 'only private.activate_league_roster_policy sets floor_activated_at and ir_activated_at; the policy stays inert until an activation call'
const LATCH_ASSIGNMENT = /\b(?:floor|ir)_activated_at\s*=(?!=)/i
const LATCH_TEXT = /(?:floor|ir)_activated_at/i

const lineAt = (source, index) => source.slice(0, index).split('\n').length

const outsideFunctions = (source) => {
  const chars = source.split('')
  for (const event of functionLifecycleEventsInSource(source)) {
    for (let index = event.start; index < event.end; index += 1) {
      if (chars[index] !== '\n') chars[index] = ' '
    }
  }
  return maskSqlNonCode(chars.join(''), { dollarQuotes: false })
}

export const rosterPolicyLatchFailures = (input) => {
  const { definitions } = input
  const migrations = input.migrations ?? []
  const failures = []
  for (const [key, definition] of definitions) {
    if (key.replace(/\(.*$/, '') === ACTIVATOR) continue
    if (!LATCH_TEXT.test(definition)) continue
    const code = maskSqlNonCode(definition, { dollarQuotes: false })
    const match = LATCH_ASSIGNMENT.exec(code)
    if (match) failures.push(`${key} line ${lineAt(code, match.index)} '${code.slice(match.index).split('\n')[0].trim()}': ${MESSAGE}`)
  }
  for (const [file, source] of migrations) {
    if (!LATCH_TEXT.test(source)) continue
    const code = outsideFunctions(source)
    const match = LATCH_ASSIGNMENT.exec(code)
    if (match) failures.push(`${file}:${lineAt(code, match.index)}: ${MESSAGE}`)
  }
  return failures
}

export default async function rosterPolicyLatch({ definitions }) {
  const directory = path.join(process.cwd(), 'supabase/migrations')
  const files = await readdir(directory).catch(() => [])
  const migrations = await Promise.all(files.filter((file) => /^\d+_.+\.sql$/.test(file)).sort()
    .map(async (file) => [file, await readFile(path.join(directory, file), 'utf8')]))
  return rosterPolicyLatchFailures({ definitions, migrations })
}
