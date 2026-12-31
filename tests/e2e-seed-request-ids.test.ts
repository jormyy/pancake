import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { json } from 'node:stream/consumers'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import { withLineupProbe } from './e2e/browser-lineup-gameplay.mjs'
import { runBrowserPerfSmoke } from './e2e/browser-perf-smoke.mjs'
import { createScenarioResourceOwner } from './e2e/scenario-resource-owner.mjs'
import { EXPECTED_DEFAULT_LINEUP_SLOTS, signInSupabaseClient } from './e2e/soak-fixtures.mjs'

const fixture = vi.hoisted(() => ({ root: '', url: '' }))
vi.mock('./e2e/env.mjs', () => ({
    resolvedEnv: () => ({ supabaseUrl: fixture.url, apiBaseUrl: `${fixture.url}/functions/v1/api`, anonKey: 'public', serviceRoleKey: 'admin' }),
    requireEnv: (env: unknown) => env,
}))
vi.mock('node:fs/promises', async importOriginal => {
    const fs = await importOriginal<typeof import('node:fs/promises')>()
    return { ...fs, readFile: (file: string) => {
        if (file !== resolve('tests/e2e-state.json')) throw new Error(`Unexpected fixture read: ${file}`)
        return fs.readFile(join(fixture.root, 'tests/e2e-state.json'), 'utf8')
    } }
})

type Player = { sportsdata_id: string; years_exp: number; nba_draft_number: number | null }
type Write = { path: string; id: string }

function fixtureServer(players: Map<string, Player>, writes: Write[]) {
    const members = Array.from({ length: 10 }, (_, i) => ({ id: `member-${i}`, user_id: crypto.randomUUID() }))
    let users = 0
    return createServer(async (req, res) => {
        const path = new URL(req.url ?? '/', fixture.url).pathname
        const table = path.slice(path.lastIndexOf('/') + 1)
        const replies: Record<string, unknown> = {
            token: { access_token: 'test-token', refresh_token: 'test-refresh', expires_in: 3600, user: { id: members[0].user_id } },
            current_season_year_et: 2027, create_league: { id: 'league', invite_code: 'TEST123456789012' },
            league_seasons: { id: 'season', season_year: 2027 }, leagues: { id: 'league' },
            league_members: req.method === 'POST' ? members.slice(0, 2) : members,
            draft_picks: Array(90).fill({}), season_weeks: [], roster_players: [], matchups: [],
            lineup_slot_templates: Object.entries(EXPECTED_DEFAULT_LINEUP_SLOTS).map(([slot_type, slot_count]) => ({ slot_type, slot_count })),
            nominations: { id: 'nomination' },
        }
        if (path === '/auth/v1/admin/users') replies.users = { id: members[users++].user_id }
        if (table === 'drafts' && req.method === 'POST') {
            const body = await json(req)
            replies.drafts = Array.isArray(body) ? body.map(row => ({ ...row, id: row.draft_type })) : { id: 'auction' }
        }
        if (table === 'players') {
            if (req.method === 'POST') for (const row of await json(req) as Player[]) players.set(row.sportsdata_id, row)
            res.setHeader('content-range', `*/${players.size}`)
            replies.players = [...players.values()].map(row => ({ ...row, id: row.sportsdata_id, display_name: row.sportsdata_id }))
        }
        if (req.method === 'POST' && req.headers.authorization === 'Bearer test-token') {
            writes.push({ path, id: req.headers['x-request-id']?.toString() ?? '' })
            if (table === 'create_league' && writes.length === 1) res.statusCode = 503
            // Stop at the commissioner denial before the performance runner opens a browser.
            if (table === 'resume') res.statusCode = writes.length === 1 ? 404 : 403
        }
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(replies[table] ?? {}))
    })
}

it('populates an empty player pool and gives seed, soak and browser writes fresh IDs except on retry', async ({ onTestFinished }) => {
    fixture.root = await mkdtemp(join(tmpdir(), 'pancake-seed-'))
    onTestFinished(() => rm(fixture.root, { recursive: true, force: true }))
    await mkdir(join(fixture.root, 'tests'))
    const players = new Map<string, Player>()
    const writes: Write[] = []
    const seen = new Set<string>()
    const checkWrites = (paths: string[], retryFirst = false) => {
        if (retryFirst) {
            const first = writes.shift()
            expect(writes[0]).toEqual(first)
        }
        expect(writes.map(write => write.path)).toEqual(paths)
        for (const { path, id } of writes) {
            expect(id, path).toMatch(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i)
            expect(seen.has(id), `Reused request ID at ${path}`).toBe(false)
            seen.add(id)
        }
        writes.length = 0
    }
    const server = fixtureServer(players, writes)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    onTestFinished(() => server[Symbol.asyncDispose]())
    fixture.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const createLeague = '/rest/v1/rpc/create_league'
    const seed = await promisify(execFile)(process.execPath, [resolve('tests/e2e/seed-league.mjs')], {
        cwd: fixture.root, env: { E2E_SEED_RUN_ID: '20261013183000', E2E_SUPABASE_URL: fixture.url,
            E2E_PANCAKE_SUPABASE_SECRET_KEY: 'admin', E2E_SUPABASE_PUBLISHABLE_KEY: 'public' },
    }).catch((error: Error) => error)
    expect.soft(players.size).toBeGreaterThanOrEqual(80)
    const rookies = [...players.values()].filter(row => row.years_exp === 0 && row.nba_draft_number != null)
    expect.soft(rookies.length).toBeGreaterThanOrEqual(20)
    if (seed instanceof Error) throw seed
    checkWrites([createLeague, ...Array(9).fill('/rest/v1/rpc/join_league_by_invite_code')], true)

    const client = await signInSupabaseClient({ supabaseUrl: fixture.url, anonKey: 'public' }, 'test@example.com', 'test', 'soak')
    for (const name of ['one', 'two']) expect((await client.rpc('create_league', { p_name: name })).error).toBeNull()
    checkWrites([createLeague, createLeague], true)

    const owner = createScenarioResourceOwner('browser fixture')
    onTestFinished(() => owner.dispose())
    await expect(Reflect.apply(runBrowserPerfSmoke, undefined, [{ season: 1, resourceOwner: owner }]))
        .rejects.toThrow('commissioner resume returned 403')
    checkWrites(Array(2).fill('/functions/v1/api/draft/auction/resume'))
})

it('limits lineup cleanup to the secondary session even after a failed read', async ({ onTestFinished }) => {
    const server = fixtureServer(new Map(), [])
    const logouts: string[] = []
    server.on('request', req => {
        const url = new URL(req.url ?? '/', fixture.url)
        if (url.pathname === '/auth/v1/logout') logouts.push(url.searchParams.get('scope') ?? 'global')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    onTestFinished(() => server[Symbol.asyncDispose]())
    fixture.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const env = { supabaseUrl: fixture.url, anonKey: 'public' }
    const manager = { email: 'manager@example.test', password: 'fixture' }
    await expect(withLineupProbe(env, manager, async () => { throw new Error('Lineup read failed') }))
        .rejects.toThrow('Lineup read failed')
    expect(logouts).toEqual(['local'])
})
