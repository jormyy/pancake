import { maskSqlNonCode } from '../check-db-function-sources.mjs'

const MESSAGE = 'the team timeline never emits trade-block event kinds or reads trade_block_items'
const CATALOG = 'private.timeline_event_catalog'
const TIMELINE = 'public.view_team_timeline'
const TRADE_BLOCK_KIND = /'[^'\n]*\b(?:trade|block)[\s_.:-]*(?:block|trade)[^'\n]*'/gi
const TRADE_BLOCK_TABLE = /\btrade_block_items\b/gi

const lineAt = (source, index) => source.slice(0, index).split('\n').length
const maskComments = (source) => source
  .replace(/--[^\n]*/g, (match) => ' '.repeat(match.length))
  .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
const failure = (key, line, statement) => `${key} line ${line} '${statement.trim()}': ${MESSAGE}`

export const timelineNoTradeBlockFailures = (definitions) => {
  const failures = []
  for (const [key, source] of definitions) {
    const name = key.replace(/\(.*$/, '')
    if (name !== CATALOG && name !== TIMELINE) continue
    const code = maskComments(source)
    for (const match of code.matchAll(TRADE_BLOCK_KIND)) {
      failures.push(failure(key, lineAt(code, match.index), code.slice(match.index).split('\n')[0]))
    }
    const blocks = maskSqlNonCode(code, { dollarQuotes: false })
    for (const match of blocks.matchAll(TRADE_BLOCK_TABLE)) {
      failures.push(failure(key, lineAt(code, match.index), code.slice(match.index).split('\n')[0]))
    }
  }
  return failures
}

export default function timelineNoTradeBlock({ definitions }) {
  return timelineNoTradeBlockFailures(definitions)
}
