#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { readFileSync, realpathSync } from 'node:fs'
import { readFile, writeFile, mkdir, readdir, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const contract = JSON.parse(readFileSync(new URL('../schemas/v2.json', import.meta.url), 'utf8'))

const supported = JSON.parse(readFileSync(new URL('../schemas/options-v2.json', import.meta.url), 'utf8'))
const maximumBytes = 2 * 1024 * 1024
const defaultApiUrl = 'https://ceeytbfmwsnzalxlkalc.supabase.co/functions/v1/api'
const exitCodes = { success: 0, usage: 2, missing: 4, limited: 5, network: 6, server: 7 }
const resources = Object.keys(contract.resources)
const views = {
  web: 'web [resource|agents.md|llms.txt] [filters] — public Markdown index, page or guide',
  'push-config': 'push-config — public web push configuration, not a subscription',
  live: 'live [--date YYYY-MM-DD] — today or yesterday in New York',
  'games-today': 'games-today — regular-season games in New York today',
  health: 'health — API release and availability',
  headshot: 'headshot NBA_ID — redirect to a PNG file or use --json for base64',
}
// Fields added after v2 shipped belong to a named extension; asking for the ones this schema knows keeps a server
// from sending them to clients installed earlier, whose schema would reject them.
const extensions = [...new Set(Object.values(contract.resources).flatMap(resource =>
  Object.values(resource.properties.items.items.properties).flatMap(field => field['x-extension'] ? [field['x-extension']] : [])))].sort()
const filters = [...new Set(['league', 'limit', 'cursor', 'season', 'week', 'team', 'player', 'draft', 'trade', 'query', 'position', 'sort', 'direction',
  ...Object.values(supported).flatMap(item => item.filters)])]
const idLookups = { league: 'leagues', team: 'teams', player: 'players', draft: 'drafts', trade: 'trades' }
const values = new Set([...filters, 'api-url', 'web-url', 'fixture', 'cache-dir'])
const flags = new Set(['json', 'text', 'no-cache', 'help', 'version'])
class CliError extends Error {
  constructor(message, code) { super(message); this.code = code }
}
function parse(args) {
  const options = {}
  const positional = []
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]
    if (!argument.startsWith('--')) { positional.push(argument); continue }
    const [key, ...rest] = argument.slice(2).split('=')
    if (Object.hasOwn(options, key) || (!values.has(key) && !flags.has(key))) throw new CliError(`Unknown or repeated option: --${key}`, 2)
    if (flags.has(key)) {
      if (rest.length) throw new CliError(`--${key} takes no value`, 2)
      options[key] = true
    } else {
      const value = rest.length ? rest.join('=') : args[++index]
      if (!value || value.startsWith('--')) throw new CliError(Object.hasOwn(idLookups,key) ? `--${key} needs a UUID; run \`pancake ${idLookups[key]}${key==='league'?'':' --league ID'}\` to find IDs` : `--${key} needs a value`, 2)
      options[key] = value
    }
  }
  if (options.json && options.text) throw new CliError('Choose --json or --text', 2)
  return { options, positional }
}
function description(name) {
  const selected = name ? { [name]: contract.resources[name] } : contract.resources
  if (name && !resources.includes(name)) throw new CliError('Unknown resource', 2)
  const requires = Object.fromEntries(Object.entries(supported).filter(([, item]) => item.requiredAny).map(([key, item]) => [key, item.requiredAny]))
  return { $schema: 'urn:pancake:cli:v2:description', version: 2,
    commands: [...resources, ...Object.keys(views), 'describe', 'explain'], views, filters, defaultApiUrl,
    resources: name ? { [name]: supported[name] } : supported,
    options: [...values, ...flags], exitCodes, requires, schemas: selected }
}
function explain(target) {
  if (!target) throw new CliError('Use explain <resource> or explain <resource.field>', 2)
  const [name, ...fields] = target.split('.')
  let schema = contract.resources[name]?.properties.items.items
  if (!schema) throw new CliError('Unknown resource', 2)
  for (const field of fields) {
    schema = schema.properties?.[field]
    if (!schema) throw new CliError('Unknown field', 2)
  }
  return { $schema: 'urn:pancake:cli:v2:explanation', version: 2, object: target, definition: schema }
}
function validate(value, schema) {
  const maxLength = schema.maxLength ?? 100000
  if ((typeof value === 'string' && value.length > maxLength && Array.from(value).length > maxLength) || (Array.isArray(value) && value.length > (schema.maxItems ?? 50))) throw new CliError('Response exceeds schema bounds', 7)
  if (schema.const !== undefined && value !== schema.const) throw new CliError('Response schema does not match', 7)
  if (schema.enum && !schema.enum.includes(value)) throw new CliError('Response contains an invalid field', 7)
  const types = Array.isArray(schema.type) ? schema.type : [schema.type]
  if (value === null && types.includes('null')) return
  if (schema.properties) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CliError('Invalid response object', 7)
    if (schema.required.some(key => !Object.hasOwn(value, key))) throw new CliError('Missing response field', 7)
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(schema.properties, key)) throw new CliError('Unexpected response field', 7)
      validate(value[key], schema.properties[key])
    }
  } else if (schema.items) {
    if (!Array.isArray(value)) throw new CliError('Invalid response list', 7)
    value.forEach(item => validate(item, schema.items))
  } else if (schema.type && !types.includes(typeof value) && !(types.includes('integer') && Number.isSafeInteger(value))) {
    throw new CliError('Invalid response field type', 7)
  }
}
function numberOption(value, fallback, max) {
  if (value === undefined) return fallback
  if (!/^[0-9]+$/.test(value) || Number(value) < 1 || Number(value) > max) throw new CliError('Invalid numeric filter', 2)
  return Number(value)
}
function calendarDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000') && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().startsWith(value)
}
function queryOptions(options, name) {
  const params = new URLSearchParams()
  numberOption(options.limit, 25, 50)
  numberOption(options.week, 1, 60)
  numberOption(options.season, 1, 2200)
  if (options.days !== undefined && !['7', '15'].includes(options.days)) throw new CliError('Invalid numeric filter', 2)
  if (name !== 'leagues' && !options.league) throw new CliError('--league is required; run `pancake leagues` to find league IDs', 2)
  if (name === 'rosters' && !options.team) throw new CliError('--team is required; run `pancake teams --league ID` to find team IDs', 2)
  if (supported[name].requiredAny && !supported[name].requiredAny.some(key => options[key] !== undefined)) {
    const hint = name === 'player-games' ? '; run `pancake players --league ID` to find player IDs' : ''
    throw new CliError(`${name} needs ${supported[name].requiredAny.map(key => `--${key}`).join(' or ')}${hint}`, 2)
  }
  for (const key of Object.keys(idLookups)) {
    if (options[key] && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(options[key])) {
      throw new CliError(`--${key} must be a UUID; run \`pancake ${idLookups[key]}${key === 'league' ? '' : ' --league ID'}\` to find IDs`, 2)
    }
  }
  if (name === 'leagues' && options.league) throw new CliError('leagues does not accept --league', 2)
  for (const key of filters) {
    if (options[key] === undefined) continue
    if (!['league','limit','cursor','sort','direction'].includes(key) && !supported[name].filters.includes(key)) throw new CliError(`--${key} is not supported for ${name}`, 2)
    if (key === 'sort' && !supported[name].sorts.includes(options[key])) throw new CliError('Invalid sort field', 2)
    if (key === 'direction' && !['asc','desc'].includes(options[key])) throw new CliError('Invalid sort direction', 2)
    if (key === 'date' && !calendarDate(options[key])) throw new CliError('Invalid text filter', 2)
    if (['query','position','source','tier'].includes(key) && (options[key].length > 100 || /[\u0000-\u001f]/.test(options[key]))) throw new CliError('Invalid text filter', 2)
    params.set(key, options[key])
  }
  params.sort()
  return params
}
async function fixtureRead(filename, name, params) {
  if ((await stat(filename)).size > maximumBytes) throw new CliError('Fixture exceeds output limit', 7)
  const fixture = JSON.parse(await readFile(filename, 'utf8'))
  let items = fixture.resources[name].items.filter(item => name === 'leagues' || item.leagueId === params.get('league'))
  for (const [key, fields] of Object.entries(supported[name].filterFields)) {
    if (!params.has(key) || !fields.length) continue
    const target = params.get(key)
    items = items.filter(item => key === 'query' ? fields.some(field => String(item[field] ?? '').toLowerCase().includes(target.toLowerCase()))
      : key === 'week' ? Number(target) >= item[fields[0]] && Number(target) <= (item[fields[1]] ?? item[fields[0]])
      : fields.some(field => Array.isArray(item[field]) ? item[field].includes(target) : String(item[field]) === target))
  }
  const tie = supported[name].tieBreaker.field
  const keys = [params.get('sort') ?? supported[name].order[0], ...supported[name].order.slice(1).filter(key=>key!==tie), tie]
  const direction = (params.get('direction') ?? supported[name].direction) === 'desc' ? -1 : 1
  items = [...items].sort((a,b) => {
    for (const [index,key] of keys.entries()) {
      if (a[key] === b[key]) continue
      if (a[key] == null) return 1
      if (b[key] == null) return -1
      return (a[key] < b[key] ? -1 : 1) * (index === 0 ? direction : 1)
    }
    return 0
  })
  let offset = 0
  if (params.has('cursor')) {
    try {
      const cursor = JSON.parse(Buffer.from(params.get('cursor'), 'base64').toString())
      if (cursor.resource !== name || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) throw new Error('Invalid cursor')
      offset = cursor.offset
    } catch { throw new CliError('Invalid fixture cursor', 2) }
  }
  const limit = Number(params.get('limit') ?? 25)
  return { $schema: `urn:pancake:public:v2:${name}`, version: 2, resource: name,
    items: items.slice(offset, offset + limit), nextCursor: offset + limit < items.length ? Buffer.from(JSON.stringify({ resource: name, offset: offset + limit })).toString('base64') : null }
}
async function trimCache(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = await Promise.all(entries.filter(entry => entry.isFile() && /^[a-f0-9]{64}\.json$/.test(entry.name)).map(async entry => ({ file: path.join(directory, entry.name), time: (await stat(path.join(directory, entry.name))).mtimeMs })))
  files.sort((a, b) => b.time - a.time || a.file.localeCompare(b.file))
  await Promise.all(files.slice(128).map(entry => unlink(entry.file)))
}
function endpoint(value) {
  let base
  try { base = new URL(value) } catch { throw new CliError('Invalid API URL; use --api-url with an HTTPS URL', 2) }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash ||
    (base.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname))) throw new CliError('Use HTTPS or a loopback HTTP API URL', 2)
  return base.href.replace(/\/+$/, '')
}
const guides = ['agents.md', 'llms.txt']
function viewUrl(name, target, options, environment, base) {
  if (options.fixture) throw new CliError('Fixtures support only JSON league resources', 2)
  if (name === 'web' && !guides.includes(target)) {
    if (target && !resources.includes(target)) throw new CliError('Unknown resource', 2)
    const params = queryOptions(options, target ?? 'leagues')
    return `${base}/public/web${target ? `/${target}` : ''}${params.size ? `?${params}` : ''}`
  }
  for (const key of filters) {
    if (options[key] !== undefined && !(key === 'date' && name === 'live')) throw new CliError(`--${key} is not supported for ${name}`, 2)
  }
  if (name === 'headshot') {
    if (!/^\d{3,10}$/.test(target)) throw new CliError('Use headshot NBA_ID with 3 to 10 digits', 2)
    return `${base}/players/headshot/${target}`
  }
  if (name === 'web' || name === 'live') {
    const origin = base === defaultApiUrl ? 'https://pancakedynasty.vercel.app' : new URL(base).origin
    const web = endpoint(options['web-url'] ?? environment.PANCAKE_WEB_URL ?? origin)
    if (name === 'web') return `${web}/${target}`
    const date = options.date ?? new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
    if (!calendarDate(date)) throw new CliError('Invalid live date', 2)
    return `${web}/api/live/${date}`
  }
  if (name === 'push-config') return `${base}/profile/web-push/config`
  return `${base}/${name === 'health' ? 'health' : 'games/today'}`
}
const text = value => typeof value === 'string' && value.trim().length > 0
const score = value => Number.isSafeInteger(value) && value >= 0
function validSide(side) {
  return text(side?.team) && score(side.score) && Array.isArray(side.players) && side.players.every(row =>
    Array.isArray(row) && row.length === 15 && text(row[0]) && /^\d+$/.test(row[0]) &&
    row.every((value, i) => !i || (i === 13 && value === null) || (Number.isFinite(value) && value >= 0)) && [0, 1].includes(row[14]))
}
function validView(name, body, url) {
  if (name === 'health') return body?.ok === true && body.service === 'pancake-supabase-api' &&
    body.runtime === 'supabase-edge' && text(body.commitSha) && text(body.edgeArtifactDigest)
  if (!Array.isArray(body?.games)) return false
  if (name === 'live') return body.version === 1 && body.date === url.split('/').at(-1) &&
    ['public', 'database'].includes(body.mode) && Number.isFinite(body.capturedAt) && body.games.every(game =>
      text(game?.id) && ['Scheduled', 'InProgress', 'Final'].includes(game.status) && Number.isFinite(game.updatedAt) &&
      validSide(game.home) && validSide(game.away) && game.home.team !== game.away.team)
  return body.games.every(game => text(game?.id) && text(game.nba_game_id) && calendarDate(game.game_date) &&
    text(game.status) && (game.game_status_text === null || typeof game.game_status_text === 'string') &&
    text(game.home_team) && text(game.away_team) && game.home_team !== game.away_team && score(game.home_score) && score(game.away_score))
}
function completePng(data) {
  // Walk chunk boundaries without inflating an untrusted image or mistaking compressed bytes for the end marker.
  if (data.length < 33 || data.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
    !data.readUInt32BE(16) || !data.readUInt32BE(20)) return false
  let pixels = false
  for (let offset = 33; offset + 12 <= data.length;) {
    const length = data.readUInt32BE(offset)
    const type = data.toString('latin1', offset + 4, offset + 8)
    if (type === 'IDAT' && length) pixels = true
    if (type === 'IEND') return pixels && length === 0 && offset + 12 === data.length
    offset += length + 12
  }
  return false
}
async function remoteRead(name, options, url, fetcher) {
  const schema = contract.resources[name]
  const cache = schema && !options['no-cache']
  const directory = options['cache-dir'] ?? path.join(homedir(), '.cache', 'pancake')
  const filename = cache && path.join(directory, `${createHash('sha256').update(url).digest('hex')}.json`)
  let cached
  if (cache) {
    try {
      cached = JSON.parse(await readFile(filename, 'utf8'))
      validate(cached.body, schema)
      if (typeof cached.etag !== 'string') cached = undefined
    } catch { cached = undefined }
  }
  let response
  let receivedResponse = false
  const exhausted = () => new CliError(receivedResponse ? 'Public API did not recover within the request budget' : 'Could not reach the public API', receivedResponse ? 7 : 6)
  const signal = AbortSignal.timeout(15000)
  // Public push configuration is a read, but the profile router requires POST and a request ID.
  const request = name === 'push-config'
    ? { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', 'x-request-id': globalThis.crypto.randomUUID() } }
    : { headers: { ...(schema && extensions.length ? { 'Pancake-Extensions': extensions.join(', ') } : {}), ...(cached ? { 'If-None-Match': cached.etag } : {}) } }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      response = await fetcher(url, { ...request, redirect: 'error', signal })
      receivedResponse = true
      if (![502,503,504].includes(response.status) || attempt === 2) break
      await response.body?.cancel()
    } catch (error) {
      if (!signal.aborted && error?.name !== 'AbortError' && !(error instanceof TypeError)) throw new CliError('Public API returned an invalid response', 7)
      if (attempt === 2 || signal.aborted) throw exhausted()
    }
    await new Promise(resolve => setTimeout(resolve, 100 * 2 ** attempt))
    if (signal.aborted) throw exhausted()
  }
  if (response.status === 304 && cached) return cached.body
  if (!response.ok) {
    const status = response.status
    await response.body?.cancel()
    throw new CliError(status === 404 ? 'Public resource not found' : status === 429 ? 'Read limit reached' : `Public API returned ${status}`,
      status === 404 ? 4 : status === 429 ? 5 : status === 400 ? 2 : 7)
  }
  if (!response.body || response.bodyUsed || response.body.locked) throw new CliError('Public API returned an empty or unreadable response', 7)
  const reader = response.body.getReader()
  const chunks = []
  let bytes = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > maximumBytes) throw new CliError('Response exceeds output limit', 7)
      chunks.push(part.value)
    }
  } catch (error) {
    if (error instanceof CliError) throw error
    if (signal.aborted || error?.name === 'AbortError' || error instanceof TypeError) throw new CliError('Public API returned an incomplete response', 7)
    throw new CliError('Public API returned an invalid response body', 7)
  } finally { try { await reader.cancel() } catch { } }
  const data = Buffer.concat(chunks, bytes)
  if (name === 'headshot') {
    if (!completePng(data)) throw new CliError('Expected a PNG headshot', 7)
    return data
  }
  if (name === 'web') {
    const page = data.toString('utf8')
    const guide = guides.includes(new URL(url).pathname.split('/').at(-1))
    if (guide ? !page.startsWith('# Pancake') : !response.headers.get('content-type')?.startsWith('text/markdown')) throw new CliError('Expected a Markdown page', 7)
    return page
  }
  let body
  try { body = JSON.parse(data.toString('utf8')) }
  catch { throw new CliError('Public API returned invalid JSON', 7) }
  if (schema) validate(body, schema)
  else if (name === 'push-config') {
    if (body?.ok !== true || !(body.publicKey === null || typeof body.publicKey === 'string')) throw new CliError('Invalid public push configuration', 7)
    return { ok: true, publicKey: body.publicKey }
  } else if (!validView(name, body, url)) {
    throw new CliError('Response schema does not match', 7)
  }
  if (cache && response.headers.has('etag')) {
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await writeFile(filename, JSON.stringify({ etag: response.headers.get('etag'), body }), { mode: 0o600 })
      await trimCache(directory)
    } catch { }
  }
  return body
}
export async function run(args, io = {}) {
  const output = io.stdout ?? process.stdout
  const errors = io.stderr ?? process.stderr
  const environment = io.env ?? process.env
  const fetcher = io.fetch ?? fetch
  let json = !output.isTTY
  try {
    const { options, positional } = parse(args)
    json = options.json || (!options.text && !output.isTTY)
    const [name, target, ...extra] = positional
    if (extra.length || (target && !['describe', 'explain', 'web', 'headshot'].includes(name))) throw new CliError('Unexpected arguments', 2)
    let result
    if (options.version) result = { version: '2.1.0', schemaVersion: 2 }
    else if (options.help || !name || name === 'describe') result = description(target)
    else if (name === 'explain') result = explain(target)
    else if (resources.includes(name) || Object.hasOwn(views, name)) {
      if (options['web-url'] && name !== 'live' && !(name === 'web' && guides.includes(target))) throw new CliError('--web-url applies only to live scores and guides', 2)
      if (name === 'headshot' && (options.text || (output.isTTY && !options.json))) throw new CliError('Redirect the PNG or use --json', 2)
      const params = resources.includes(name) ? queryOptions(options, name) : null
      if (params && options.fixture) {
        result = await fixtureRead(options.fixture, name, params)
        validate(result, contract.resources[name])
      } else {
        const base = endpoint(options['api-url'] ?? environment.PANCAKE_API_URL ?? defaultApiUrl)
        const url = params ? `${base}/public/v2/${name}?${params}` : viewUrl(name, target, options, environment, base)
        result = await remoteRead(name, options, url, fetcher)
        if (name === 'web' && !options.json) { output.write(result); return 0 }
        if (name === 'headshot') {
          if (!options.json) { output.write(result); return 0 }
          result = { contentType: 'image/png', base64: result.toString('base64') }
        }
      }
    } else throw new CliError(`Unknown command: ${name}`, 2)
    const encoded = JSON.stringify(result)
    if (Buffer.byteLength(encoded) > maximumBytes) throw new CliError('Response exceeds output limit', 7)
    if (json) output.write(`${encoded}\n`)
    else if (result.items) output.write(result.items.map(item => Object.entries(item).map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`).join('  ')).join('\n') + `\n${result.nextCursor ? `nextCursor=${result.nextCursor}\n` : ''}`)
    else output.write(`${JSON.stringify(result, null, 2)}\n`)
    return 0
  } catch (error) {
    const code = error instanceof CliError ? error.code : 7
    const message = error instanceof CliError ? error.message : 'Could not read public data'
    errors.write(json ? `${JSON.stringify({ $schema: 'urn:pancake:cli:v2:error', version: 2, error: { code, message } })}\n` : `${message}\n`)
    return code
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = await run(process.argv.slice(2))
