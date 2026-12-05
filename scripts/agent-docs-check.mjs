import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const TOP_LEVEL = [
  'app', 'components', 'lib', 'scripts', 'tools', 'tests', 'supabase', 'docs', 'core',
  'packages', 'hooks', 'contexts', 'constants', 'types', 'server', 'api', 'public',
  'assets', 'eslint', '.claude', '.github',
]
const EXCLUDED_MARKDOWN = [/^supabase\/migrations\//, /^tests\/fixtures\//, /^public\//, /^packages\//]
const CODE_FILE = /^(scripts|tools)\/.+\.(mjs|js|py|sh)$/
const SKIP_TOKEN = /[<>*{$~]|\.\.\./
const URL_TOKEN = /^[a-z][a-z0-9+.-]*:\/\//i

const root = path.resolve(process.argv[2] ?? process.cwd())
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter((file) => file && existsSync(path.join(root, file)))
const trackedFiles = new Set(tracked)
const trackedDirectories = new Set()
for (const file of tracked) {
  const parts = file.split('/')
  for (let index = 1; index < parts.length; index += 1) trackedDirectories.add(parts.slice(0, index).join('/'))
}
const scripts = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts ?? {}

const lineAt = (text, index) => text.slice(0, index).split('\n').length
const findings = []
const add = (file, index, reason) => findings.push({ file, line: lineAt(texts.get(file), index), reason })
const texts = new Map()
const read = (file) => {
  if (!texts.has(file)) texts.set(file, readFileSync(path.join(root, file), 'utf8'))
  return texts.get(file)
}
const existsTracked = (token) => trackedFiles.has(token) || trackedDirectories.has(token.replace(/\/$/, ''))

const hasScript = (name, text, index) => {
  if (name in scripts) return true
  const end = text.indexOf('\n', index)
  const tail = text.slice(index, end === -1 ? text.length : end)
  for (const match of tail.matchAll(/--workspace[=\s]+([\w@/.-]+)|-w\s+([\w@/.-]+)/g)) {
    const directory = (match[1] ?? match[2]).replace(/[.,;!?]+$/, '')
    try {
      if (JSON.parse(readFileSync(path.join(root, directory, 'package.json'), 'utf8')).scripts?.[name]) return true
    } catch {}
  }
  return false
}

const checkNpm = (file) => {
  const text = read(file)
  for (const match of text.matchAll(/\bnpm\s+run\s+(?:["'`])?([^\s"'`]+)/g)) {
    const name = match[1].replace(/[.,;!?]+$/, '')
    if (!name || name.endsWith(':') || SKIP_TOKEN.test(name) || URL_TOKEN.test(name)) continue
    if (!hasScript(name, text, match.index)) add(file, match.index, `unknown npm script "${name}"`)
  }
}

const checkPaths = (file) => {
  const text = read(file)
  const candidates = []
  for (const match of text.matchAll(/`([^`\n]+)`/g)) candidates.push([match[1], match.index])
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) candidates.push([match[1], match.index])
  for (const [raw, index] of candidates) {
    let token = raw.trim()
    if (token.startsWith('<') && token.endsWith('>')) token = token.slice(1, -1)
    if (SKIP_TOKEN.test(token) || URL_TOKEN.test(token)) continue
    token = token.replace(/[.,;:!?]+$/, '').split('#')[0].replace(/:\d+(?:-\d+)?$/, '').replace(/^\.\//, '')
    if (!token) continue
    const isLink = text.slice(index, index + 1) === '['
    const target = isLink ? path.posix.normalize(path.posix.join(path.posix.dirname(file), token)) : token
    const isTop = TOP_LEVEL.includes(target.split('/')[0])
    const isRootFile = !target.includes('/') && trackedFiles.has(target)
    if (!isTop && !isRootFile) continue
    if (!existsTracked(target)) add(file, index, `missing path "${target}"`)
  }
}

for (const file of tracked) {
  if (file.endsWith('.md') && !EXCLUDED_MARKDOWN.some((pattern) => pattern.test(file))) {
    checkNpm(file)
    checkPaths(file)
  } else if (CODE_FILE.test(file)) {
    checkNpm(file)
  }
}

findings.sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line)
for (const finding of findings) console.log(`${finding.file}:${finding.line}: ${finding.reason}`)
if (findings.length > 0) process.exitCode = 1
