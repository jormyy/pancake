import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { afterEach, expect, it, vi } from 'vitest'
import { clientRealtimeTables, publicationDifference, publicationTables, repositoryPublicationTables } from './helpers/realtime-publication'

// Capture the actual compiler's work counters without changing the program or its checker.
vi.mock('typescript', async importOriginal => {
    const { default: compiler } = await importOriginal<{ default: typeof ts }>()
    return { default: { ...compiler, createProgram: vi.fn(compiler.createProgram) } }
})
afterEach(() => { vi.mocked(ts.createProgram).mockClear() })

it('retains the legacy publication while every watched table gains a broadcast trigger', () => {
    const published = repositoryPublicationTables()
    expect(publicationDifference(clientRealtimeTables(), published).missing).toEqual([])
    const migration = readFileSync('supabase/migrations/20261214004000_live_broadcast.sql', 'utf8')
    const broadcasts = [...migration.matchAll(/CREATE TRIGGER broadcast_live_change AFTER INSERT OR UPDATE OR DELETE ON public\.([a-z_]+)/g)].map(([, table]) => table)
    expect(publicationDifference(published, broadcasts)).toEqual({ missing: [], unwatched: [] })
}, 15000)

it('ignores untracked source files left by other test suites', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pancake-realtime-tracked-'))
    try {
        for (const directory of ['app', 'components', 'constants', 'contexts', 'hooks', 'lib']) mkdirSync(path.join(root, directory))
        execFileSync('git', ['init', '-q', root])
        writeFileSync(path.join(root, 'lib/client.ts'), "const channel = { on: (...args: unknown[]) => args }; channel.on('postgres_changes', { table: 'drafts' })")
        execFileSync('git', ['add', 'lib/client.ts'], { cwd: root })
        mkdirSync(path.join(root, 'lib/generated-fixture'))
        writeFileSync(path.join(root, 'lib/generated-fixture/client.ts'), "const channel = { on: (...args: unknown[]) => args }; channel.on('postgres_changes', { table: 'temporary_fixture_only' })")
        expect(clientRealtimeTables(root)).toEqual(['drafts'])
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

it('follows aliases and watch helpers without counting unused factories or unrelated table properties', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pancake-realtime-contract-'))
    try {
        mkdirSync(path.join(root, 'lib'))
        const sources = {
            'lib/realtime.ts': 'export function subscribeToTableChanges(name: string, options: unknown) { return options }',
            'lib/watches.ts': `function scope(league: string, watches: { table: string }[]) {
                return watches.map(watch => ({ ...watch, filter: league }))
            }
            export function active(league: string) { return scope(league, [{ table: 'trades' }]) }
            export function unused() { return [{ table: 'roster_transactions' }] }`,
            'client.ts': `import { subscribeToTableChanges as subscribe } from './lib/realtime'
            import { active } from './lib/watches'
            const style = { table: 'unused_style' }
            subscribe('trade', { watches: active('league') })
            subscribe('claims', { watches: ['member'].flatMap(member => [{ table: 'waiver_claims', filter: member }]) })
            const channel = { on: (...args: unknown[]) => args }
            channel.on('postgres_changes', { table: 'matchup_forecasts' })
            void import('./lib/realtime').then(({ subscribeToTableChanges }) => {
                subscribeToTableChanges('hints', { watches: [{ table: 'league_change_hints' }] })
            })`,
        }
        for (const [file, source] of Object.entries(sources)) writeFileSync(path.join(root, file), source)
        expect(clientRealtimeTables(root, Object.keys(sources).map(file => path.join(root, file)))).toEqual(['league_change_hints', 'matchup_forecasts', 'trades', 'waiver_claims'])
        writeFileSync(path.join(root, 'client.ts'), `import { subscribeToTableChanges } from './lib/realtime'
            const table = String(Date.now())
            subscribeToTableChanges('unknown', { watches: [{ table: table }] })`)
        expect(() => clientRealtimeTables(root, Object.keys(sources).map(file => path.join(root, file)))).toThrow('Cannot resolve realtime watch')
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

it('counts a subscription opened under another name and rejects a use that could hide one', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pancake-realtime-renamed-'))
    try {
        mkdirSync(path.join(root, 'lib'))
        const unrelated = Array.from({ length: 256 }, (_, i) => `identity(${i})`)
        const sources = {
            'lib/unrelated.ts': `function identity<T>(value: T) { return value }\n${unrelated.join('\n')}`,
            'lib/realtime.ts': 'export function subscribeToTableChanges(name: string, options: unknown) { return options }',
            'lib/live.ts': "export { subscribeToTableChanges as openLive } from './realtime'",
            'client.ts': `import { openLive } from './lib/live'
            const open = openLive
            open('draft', { watches: [{ table: 'drafts' }] })`,
        }
        const files = Object.keys(sources).map(file => path.join(root, file))
        for (const [file, source] of Object.entries(sources)) writeFileSync(path.join(root, file), source)
        expect(clientRealtimeTables(root, files)).toEqual(['drafts'])
        const program: ts.Program = vi.mocked(ts.createProgram).mock.results[0].value
        expect(program.getInstantiationCount()).toBeLessThan(unrelated.length)
        writeFileSync(path.join(root, 'client.ts'), `import { openLive } from './lib/live'
            openLive('draft', { watches: [{ table: 'drafts' }] })
            const each = [openLive]
            each.forEach(open => open('claims', { watches: [{ table: 'waiver_claims' }] }))`)
        expect(() => clientRealtimeTables(root, files)).toThrow('Cannot resolve realtime watch in client.ts: [openLive]')
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

it('rejects both a missing subscription and an unwatched publication table', () => {
    expect(publicationDifference(['drafts', 'league_change_hints'], ['drafts'])).toEqual({ missing: ['league_change_hints'], unwatched: [] })
    expect(publicationDifference(['drafts'], ['drafts', 'matchups'])).toEqual({ missing: [], unwatched: ['matchups'] })
})

it('applies publication changes in migration order after the last replacement', () => {
    expect(publicationTables([
        'ALTER PUBLICATION supabase_realtime ADD TABLE public.matchups;',
        'ALTER PUBLICATION supabase_realtime SET TABLE public.drafts, public.matchups;',
        'ALTER PUBLICATION supabase_realtime DROP TABLE public.matchups; ALTER PUBLICATION supabase_realtime ADD TABLE public.league_change_hints;',
    ])).toEqual(['drafts', 'league_change_hints'])
})

it('rejects a later publication change it cannot resolve statically', () => {
    expect(() => publicationTables([
        'ALTER PUBLICATION supabase_realtime SET TABLE public.drafts;',
        'DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.matchups; END $$;',
    ])).toThrow('Cannot resolve a later realtime publication change')
})
