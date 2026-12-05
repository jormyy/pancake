const converters = new Set([
  'private/draft_year_for_season.sql',
  'private/future_pick_window.sql',
  'private/season_year_after.sql',
  'private/setup_season_year_et.sql',
  'private/trade_deadline_for_season.sql',
  'public/current_season_year_et.sql',
])

const pickScope = /(pick|draft|trade|season)[a-z_]*\.sql$/
const pickTables = /\b(draft_picks|drafts|trade_items)\b/
const offByOne = /\b(?:[a-z_]+\.)?(?![a-z_]*draft_year\b)[a-z_]*year\s*[-+]\s*1(?![0-9.])/gi
const extractYear = /\bextract\s*\(\s*year\s+from\b/gi
const returnYearLiteral = /\breturn\b[^;\n]*?\b\d{4}\s*-\s*1(?![0-9.])/gi
const assignedYearLiteral = /(?::=|(?<![<>=!])=(?!=)|\bdefault\b)\s*\d{4}\s*-\s*1(?![0-9.])/gi

const message = 'Convert between league season years and draft years only with private.draft_year_for_season, private.future_pick_window or private.season_year_after; inline year +/- 1, extract(year ...) - 1 or a bare four-digit year minus 1 put picks one year off in 57aa5917 and 8a8ed53b.'

const closingParen = (source, open) => {
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '(') depth += 1
    else if (source[index] === ')' && --depth === 0) return index
  }
  return -1
}

function yearArithmetic(relativePath, source) {
  if (converters.has(relativePath)) return []
  const body = source.replace(/--[^\n]*/g, '')
  if (!pickScope.test(relativePath) && !pickTables.test(body)) return []
  const failures = []
  const lines = body.split('\n')
  const report = (index, text) => failures.push(`${relativePath}:${index + 1}: ${text}: ${message}`)
  const lineAt = (index) => body.slice(0, index).split('\n').length
  for (const [index, line] of lines.entries()) {
    for (const match of line.matchAll(offByOne)) report(index, match[0])
  }
  for (const match of body.matchAll(extractYear)) {
    const open = match.index + match[0].lastIndexOf('(')
    const close = closingParen(body, open)
    if (close === -1) continue
    const tail = /^(?:\s*::\s*[A-Za-z_]\w*)*\s*-\s*1(?![0-9.])/.exec(body.slice(close + 1))
    if (tail) report(lineAt(match.index) - 1, `extract(year ...) - 1`)
  }
  for (const match of body.matchAll(returnYearLiteral)) report(lineAt(match.index) - 1, match[0].trim())
  for (const match of body.matchAll(assignedYearLiteral)) report(lineAt(match.index) - 1, match[0].trim())
  return failures
}

const sourceName = (key) => `${key.replace(/\(.*$/, '').replace('.', '/')}.sql`

/** @param {{ definitions: Map<string, string> }} input */
export default function ({ definitions }) {
  return [...definitions].flatMap(([key, definition]) => yearArithmetic(sourceName(key), definition))
}
