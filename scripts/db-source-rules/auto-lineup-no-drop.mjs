import { maskSqlNonCode } from '../check-db-function-sources.mjs'

const MESSAGE = 'Auto Lineup never changes taxi or drops a player; emit a taxi_ineligible notice instead'
const AUTO_LINEUP = new Set([
  'private.plan_auto_ir',
  'public.apply_pre_tipoff_lineup',
  'public.auto_manage_ir_service',
  'public.auto_manage_ir_tipoff_service',
  'public.auto_set_lineup_atomic',
  'public.auto_set_lineup_atomic_unchecked',
  'public.auto_set_lineup_service_atomic',
])
const CHECKS = [
  { pattern: /\bDELETE\s+FROM\s+(?:ONLY\s+)?(?:public\.)?roster_players\b/i, reason: 'deletes roster_players' },
  { pattern: /\b(?:public\.)?(?:drop_player_atomic|release_roster_player_to_waivers)\s*\(/i, reason: 'calls a drop routine' },
  { pattern: /\bSET\b[^;]{0,400}?\bis_on_taxi\s*=(?!=)/i, reason: 'writes is_on_taxi' },
  { pattern: /\bINSERT\s+INTO\s+(?:public\.)?roster_players\s*\([^)]*\bis_on_taxi\b/i, reason: 'inserts a taxi row' },
  { pattern: /\b(?:public\.)?toggle_taxi_atomic\s*\(/i, reason: 'calls toggle_taxi_atomic' },
]

const lineAt = (source, index) => source.slice(0, index).split('\n').length

const functionBody = (definition) => {
  const open = /\bAS\s+(\$[A-Za-z0-9_]*\$)/i.exec(definition)
  if (!open) return definition
  const start = open.index + open[0].length
  const end = definition.indexOf(open[1], start)
  return definition.slice(start, end === -1 ? undefined : end)
}

export default function autoLineupNoDropFailures({ definitions }) {
  return [...definitions].flatMap(([key, definition]) => {
    if (!AUTO_LINEUP.has(key.replace(/\(.*$/, ''))) return []
    const code = maskSqlNonCode(functionBody(definition), { dollarQuotes: false })
    return CHECKS.flatMap(({ pattern, reason }) => {
      const match = pattern.exec(code)
      if (!match) return []
      return [`${key} line ${lineAt(code, match.index)} '${code.slice(match.index).split('\n')[0].trim()}' ${reason}: ${MESSAGE}`]
    })
  })
}
