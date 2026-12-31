import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { run } from '../../packages/pancake-cli/bin/pancake.mjs'
import { createLiveHandler } from '../../server/live/handler'
import { createPublicHandler, resourceNames } from '../../supabase/functions/api/public/handler'
import fixture from '../fixtures/public-cli/league-v2.json'

const base = 'http://127.0.0.1:58921/functions/v1/api'
const league = '15927bb2-93a5-4a6e-8174-036b166fd754'
const team = '6d226308-5169-4c8a-b2ba-4b176ba59645'
const now = () => Date.parse('2026-12-28T08:44:30Z')
const pages = createPublicHandler({
  admit: async () => ({ status: 200 }),
  read: async (_, resource) => ({
    status: 200, hasMore: false,
    items: resource === 'league' ? [{ ...fixture.resources.league.items[0], id: league, leagueId: league, name: 'Pancake E2E', seasonId: 'dc591dce-8f04-499a-a619-699bd37e46f5', seasonYear: 2027, timezone: 'America/Los_Angeles' }] : [],
  }),
}, () => 0, () => new Date(now()))
const live = createLiveHandler({ now, disabled: () => true })

async function invoke(...args: string[]) {
  let stdout = '', stderr = ''
  const requests: URL[] = []
  const calls: Request[] = []
  const code = await run(args, {
    stdout: { isTTY: false, write: (chunk: string) => { stdout += chunk } },
    stderr: { write: (chunk: string) => { stderr += chunk } },
    env: { PANCAKE_API_URL: base },
    fetch: (url: string, init: RequestInit) => {
      const request = new Request(url, init)
      const target = new URL(url)
      requests.push(target)
      calls.push(request)
      if (['/llms.txt', '/agents.md'].includes(target.pathname)) return new Response(readFileSync(`public${target.pathname}`, 'utf8'))
      if (target.pathname.endsWith('/profile/web-push/config')) return Response.json({ ok: true, publicKey: null })
      if (target.pathname.startsWith('/api/live/')) return live(request)
      return pages(request, target.pathname.slice(new URL(base).pathname.length))
    },
  })
  return { code, stdout, stderr, requests, calls }
}

it('exposes the public Markdown index and every league view with their own required filters', async () => {
  const index = await invoke('web')
  expect(index.code).toBe(0)
  expect(index.stdout).toContain('# Pancake public league data')
  for (const name of resourceNames) {
    const filters = name === 'rosters' ? ['--team', team] : name === 'player-games' ? ['--week', '11'] : []
    const result = await invoke('web', name, ...(name === 'leagues' ? [] : ['--league', league]), ...filters)
    expect(result.code, `${name}: ${result.stderr}`).toBe(0)
    expect(result.stdout).toContain(`Same data as JSON: ${base}/public/v2/${name}`)
    expect(result.requests.map(url => url.pathname)).toEqual([`/functions/v1/api/public/web/${name}`])
  }
})

it('reads live scores from the web origin, including the database fallback, without a league', async () => {
  const result = await invoke('live', '--date', '2026-12-27', '--json')
  expect(result.code).toBe(0)
  expect(result.requests.map(url => url.href)).toEqual(['http://127.0.0.1:58921/api/live/2026-12-27'])
  expect(JSON.parse(result.stdout)).toMatchObject({ version: 1, mode: 'database', games: [], date: '2026-12-27' })
})

it('accepts nullable unknown minutes in public live lines while rejecting invalid minute values', async () => {
  const snapshot = (minutes: number | null | string) => ({
    version: 1, mode: 'public', date: '2026-12-27', capturedAt: now(),
    games: [{
      id: 'espn:401910212', nbaId: null, espnId: '401910212', source: 'espn', status: 'InProgress', updatedAt: now(),
      period: 1, clock: 'PT7M02S', statusText: 'Q1 7:02',
      home: { team: 'CHA', score: 13, players: [['101', 13, 2, 1, 0, 0, 0, 1, 5, 8, 2, 2, 1, 6, 0]] },
      away: { team: 'ORL', score: 8, players: [['4712849', 8, 1, 1, 0, 0, 0, 0, 4, 6, 0, 0, 0, minutes, 0]] },
    }],
  })
  const runWith = async (minutes: number | null | string) => {
    let stdout = '', stderr = ''
    const code = await run(['live', '--date', '2026-12-27', '--json'], {
      stdout: { isTTY: false, write: (chunk: string) => { stdout += chunk } },
      stderr: { write: (chunk: string) => { stderr += chunk } },
      env: { PANCAKE_API_URL: base },
      fetch: async () => Response.json(snapshot(minutes)),
    })
    return { code, stdout, stderr }
  }
  const ok = await runWith(null)
  expect(ok.code, ok.stderr).toBe(0)
  expect(JSON.parse(ok.stdout).games[0].away.players[0][13]).toBeNull()
  expect((await runWith(-1)).code).toBe(7)
  expect((await runWith('-')).code).toBe(7)
})

it('discovers the other anonymous reads and the per-view sort and filter choices offline', async () => {
  const result = await invoke('describe', 'player-games')
  const description = JSON.parse(result.stdout)
  expect(description.commands).toEqual(expect.arrayContaining(['web', 'live', 'health', 'games-today', 'headshot']))
  expect(description.resources['player-games'].filters).toEqual(expect.arrayContaining(['player', 'week']))
  expect(description.resources['player-games'].sorts).toContain('id')
  expect(result.requests).toHaveLength(0)
})

it('reads the public guides from the chosen web origin', async () => {
  for (const path of ['agents.md', 'llms.txt']) {
    const result = await invoke('web', path, '--web-url', 'http://127.0.0.1:38830')
    expect(result.requests.map(url => url.href)).toEqual([`http://127.0.0.1:38830/${path}`])
    expect(result.stdout).toContain('/public/web')
    expect(result.code).toBe(0)
  }
})

it('requests just the anonymous push configuration, not a registration', async () => {
  const { calls, code } = await invoke('push-config')
  expect(code).toBe(0)
  expect(calls).toHaveLength(1)
  expect(calls[0].url).toBe(`${base}/profile/web-push/config`)
  expect(calls[0].method).toBe('POST')
  expect(calls[0].headers.has('authorization')).toBe(false)
  expect(calls[0].headers.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/)
  expect(await calls[0].json()).toEqual({})
})
