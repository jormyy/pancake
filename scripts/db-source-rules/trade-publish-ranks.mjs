const MESSAGE = 'trade publication writes only dynasty_rankings rows with source onenumberhoops.com; players.dynasty_rank belongs to the Hashtag ranking sync'
const TRADE_FUNCTION = /trade/i
const RANKING_WRITE = /\b(?:INSERT\s+INTO|DELETE\s+FROM|UPDATE)\s+(?:public\.)?dynasty_rankings\b/gi
const ONENUMBERHOOPS = /'onenumberhoops\.com'/i
const ONENUMBERHOOPS_SOURCE = /\bsource\s*=\s*'onenumberhoops\.com'/i
const PLAYER_RANK_WRITE = [
  /\bUPDATE\s+(?:public\.)?players\b[^;]*?\bSET\b[^;]*?\bdynasty_rank\s*=/i,
  /\bINSERT\s+INTO\s+(?:public\.)?players\s*\([^)]*\bdynasty_rank\b/i,
]

const lineAt = (source, index) => source.slice(0, index).split('\n').length

const stripComments = (source) => source.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
const maskStrings = (source) => source.replace(/'(?:''|[^'])*'/g, (literal) => ' '.repeat(literal.length))
const hasTopLevelOr = (statement) => {
  const where = /\bWHERE\b/i.exec(statement)
  if (!where) return false
  const code = maskStrings(statement)
  let depth = 0
  for (let index = where.index + where[0].length; index < code.length; index += 1) {
    if (code[index] === '(') depth += 1
    else if (code[index] === ')') depth -= 1
    else if (depth === 0 && /^or\b/i.test(code.slice(index)) && !/[A-Za-z0-9_]/.test(code[index - 1] ?? '')) return true
  }
  return false
}

export default function tradePublishRankFailures({ definitions }) {
  return [...definitions].flatMap(([key, definition]) => {
    if (!TRADE_FUNCTION.test(key.replace(/\(.*$/, ''))) return []
    const code = stripComments(definition)
    const failures = []
    for (const pattern of PLAYER_RANK_WRITE) {
      const match = pattern.exec(code)
      if (match) failures.push(`${key} line ${lineAt(code, match.index)} '${code.slice(match.index).split('\n')[0].trim()}': ${MESSAGE}`)
    }
    for (const match of code.matchAll(RANKING_WRITE)) {
      const statement = code.slice(match.index, code.indexOf(';', match.index) === -1 ? undefined : code.indexOf(';', match.index))
      const insert = /^INSERT\s+INTO/i.test(match[0])
      if (insert ? !ONENUMBERHOOPS.test(statement) : !ONENUMBERHOOPS_SOURCE.test(statement) || hasTopLevelOr(statement)) {
        failures.push(`${key} line ${lineAt(code, match.index)} '${code.slice(match.index).split('\n')[0].trim()}': ${MESSAGE}`)
      }
    }
    return failures
  })
}
