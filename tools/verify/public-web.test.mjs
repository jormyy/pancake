import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { createPublicHandler } from '../../supabase/functions/api/public/handler.ts'

const fixture = JSON.parse(await readFile(new URL('../../tests/fixtures/public-cli/league-v2.json', import.meta.url), 'utf8'))
const execute = promisify(execFile)
const league = fixture.resources.leagues.items[0].id

async function publicApi(t, { standingsDown = false, picks = [], name = 'Blue Moon', searches = [] } = {}) {
  const { resources } = structuredClone(fixture)
  resources.league.items[0].name = resources.leagues.items[0].name = name
  resources.league.items[0].seasonYear = resources.seasons.items[0].seasonYear = 2027
  resources.leagues.items.push({ id: '22222222-2222-4222-8222-222222222222', name: 'Blue Sky', status: 'active' })
  resources['nba-games'].items[0].gameDate = '2026-12-13'
  resources['pick-values'].items = picks
  const handler = createPublicHandler({
    admit: async () => ({ status: 200 }),
    read: async (id, resource, { query, offset, limit }) => {
      if (id && id !== league) return { status: 404 }
      if (standingsDown && resource === 'standings') return { status: 503 }
      const rows = resources[resource].items.filter(row => resource !== 'leagues' || !query || row.name.toLowerCase().includes(query.toLowerCase()))
      return { status: 200, items: rows.slice(offset, offset + limit), hasMore: rows.length > offset + limit }
    },
  }, () => 0)
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`)
    if (url.pathname.endsWith('/v2/leagues')) searches.push(url.searchParams.getAll('query'))
    const response = await handler(new Request(url, { headers: req.headers }), url.pathname.slice('/functions/v1/api'.length))
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(await response.text())
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server[Symbol.asyncDispose]())
  return `http://127.0.0.1:${server.address().port}/functions/v1/api`
}

async function verify(t, options) {
  const api = await publicApi(t, options)
  const directory = await mkdtemp(path.join(tmpdir(), 'pancake-public-web-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const receipt = path.join(directory, 'receipt.json')
  const { code = 0, stdout } = await execute(process.execPath, ['tools/verify/public-web.mjs', `--api=${api}`,
    '--name=Blue Moon', '--ambiguous=Blue', `--receipt=${receipt}`]).catch(error => {
    if (error.code !== 1) throw error
    return error
  })
  t.diagnostic(stdout.split('\n')[0])
  return { code, ...JSON.parse(await readFile(receipt, 'utf8')) }
}

test('matching 503s on positive standings reads fail verification, unlike expected errors', async t => {
  const result = await verify(t, { standingsDown: true })
  assert.equal(result.code, 1)
  assert.equal(result.passed, false)
  assert.deepEqual(result.skipped, [])
  const failed = result.checks.filter(check => !check.passed)
  assert.ok(failed.some(check => check.name.startsWith('standings defaults')))
  for (const check of failed) {
    assert.match(check.name, /^standings /)
    assert.match(check.detail, /json 503 web 503/)
  }
})

test('parity covers populated pick slot columns with no skipped reads', async t => {
  const result = await verify(t, { picks: fixture.resources['pick-values'].items })
  assert.equal(result.code, 0, result.failures.join('\n'))
  assert.equal(result.passed, true)
  assert.deepEqual(result.skipped, [])
  assert.ok(result.checks.some(check => check.name.startsWith('pick-values defaults') && check.passed))
})

test('the advertised JSON request includes the pick slots shown on the page', async t => {
  const picks = fixture.resources['pick-values'].items
  const api = await publicApi(t, { picks })
  const page = await (await fetch(`${api}/public/web/pick-values?league=${league}`)).text()
  const url = page.match(/^- Same data as JSON: (\S+)/m)?.[1]
  assert.equal(url, `${api}/public/v2/pick-values?league=${league}`)
  const header = page.match(/`(Pancake-Extensions): ([^`]+)`/i)
  const headers = header ? { [header[1]]: header[2] } : {}
  const json = await (await fetch(url, { headers })).json()
  assert.deepEqual(json.items, picks)
  const legacy = await (await fetch(url)).json()
  assert.equal('projectedSlot' in legacy.items[0], false)
})

for (const name of ['Blue Moon', "Moon's $5 Club", 'Blue `Moon`']) {
  test(`the displayed search command finds ${name} as one argument`, async t => {
    const searches = []
    const api = await publicApi(t, { name, searches })
    const page = await (await fetch(`${api}/public/web/leagues?${new URLSearchParams({ query: name })}`)).text()
    const example = page.match(/^- Same data from the CLI: (`+)(.+)\1$/m)
    assert.ok(example)
    const [, fence, command] = example
    assert.ok(!command.includes(fence), 'the full command must be inside the Markdown code span')
    const home = await mkdtemp(path.join(tmpdir(), 'pancake-public-cli-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    await symlink(new URL('../../packages/pancake-cli/bin/pancake.mjs', import.meta.url), path.join(home, 'pancake'))
    const { stdout } = await execute('sh', ['-c', command], {
      env: { HOME: home, PATH: home + path.delimiter + process.env.PATH, PANCAKE_API_URL: api },
    })
    assert.deepEqual(searches, [[name]])
    assert.deepEqual(JSON.parse(stdout).items.map(item => item.name), [name])
  })
}
