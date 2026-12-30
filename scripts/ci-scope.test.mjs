import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { computeCiScope, discoverFormalSuites } from './ci-scope.mjs'

test('UI-only pull request skips Edge and formal checks', () => {
    const scope = computeCiScope({
        event: 'pull_request',
        changedFiles: ['components/players/PlayerRow.tsx', 'app/(tabs)/players.tsx', 'tests/ui/filter-select.test.tsx'],
    })
    assert.equal(scope.edge, false)
    assert.equal(scope.formal, false)
    assert.deepEqual(scope.formalSuites, [])
    assert.equal(scope.formalNeedsJava, false)
    assert.equal(scope.workQueueReplays, false)
})

test('indirect mutation-queue dependency selects only mutation-queue without Java', () => {
    const scope = computeCiScope({
        event: 'pull_request',
        changedFiles: ['lib/api-client.ts'],
    })
    assert.equal(scope.edge, false)
    assert.equal(scope.formal, true)
    assert.deepEqual(scope.formalSuites, ['mutation-queue'])
    assert.equal(scope.formalNeedsJava, false)
    assert.equal(scope.workQueueReplays, false)
})

test('work-queue SQL runs without historical replays on PR while model edits enable replays', () => {
    const sqlOnly = computeCiScope({
        event: 'pull_request',
        changedFiles: ['supabase/sql/functions/by-name/private/work_claim.sql'],
    })
    assert.equal(sqlOnly.formal, true)
    assert.deepEqual(sqlOnly.formalSuites, ['lock-order', 'work-queue'])
    assert.equal(sqlOnly.formalNeedsJava, true)
    assert.equal(sqlOnly.workQueueReplays, false)

    const modelEdit = computeCiScope({
        event: 'pull_request',
        changedFiles: ['tools/formal/work-queue/WorkQueue.tla'],
    })
    assert.equal(modelEdit.formal, true)
    assert.deepEqual(modelEdit.formalSuites, ['work-queue'])
    assert.equal(modelEdit.formalNeedsJava, true)
    assert.equal(modelEdit.workQueueReplays, true)
})

test('migration edit triggers migration-backed formal suites without work-queue or Edge', () => {
    const scope = computeCiScope({
        event: 'pull_request',
        changedFiles: ['supabase/migrations/20270116000000_example.sql'],
    })
    assert.equal(scope.edge, false)
    assert.equal(scope.formal, true)
    assert.deepEqual(scope.formalSuites, ['trade-roster-holds', 'waiver-run'])
    assert.equal(scope.formalNeedsJava, true)
    assert.equal(scope.workQueueReplays, false)
})

test('indirect Edge dependencies trigger Edge checks on pull requests', () => {
    for (const file of [
        'types/database.ts',
        'tests/fixtures/pick-slot-input.json',
        'tests/fixtures/autoset-michael.json',
        'tests/db/stats-certification-backup.mjs',
        'supabase/sql/functions/by-name/public/prune_unbounded_history.sql',
        'core/src/scoring/formula.ts',
        'deno.lock',
    ]) {
        const scope = computeCiScope({ event: 'pull_request', changedFiles: [file] })
        assert.equal(scope.edge, true, `expected ${file} to trigger Edge checks`)
    }
})

test('push to main, unavailable diff, and workflow edits retain full coverage', () => {
    const allSuites = discoverFormalSuites().map((suite) => suite.name)
    for (const input of [
        { event: 'push', changedFiles: null },
        { event: 'pull_request', changedFiles: null },
        { event: 'pull_request', changedFiles: ['.github/workflows/ci.yml'] },
        { event: 'pull_request', changedFiles: ['scripts/ci-scope.mjs'] },
    ]) {
        const scope = computeCiScope(input)
        assert.equal(scope.edge, true)
        assert.equal(scope.formal, true)
        assert.deepEqual(scope.formalSuites, allSuites)
        assert.equal(scope.formalNeedsJava, true)
        assert.equal(scope.workQueueReplays, true)
    }
})

test('discovers transitive imports past export statements and fails open for unknown formal suites', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pancake-ci-scope-'))
    try {
        mkdirSync(path.join(root, 'lib/cache'), { recursive: true })
        mkdirSync(path.join(root, 'tools/formal/mutation-queue'), { recursive: true })
        mkdirSync(path.join(root, 'tools/formal/new-unmapped'), { recursive: true })
        mkdirSync(path.join(root, 'supabase/functions/api'), { recursive: true })
        mkdirSync(path.join(root, 'tests/fixtures'), { recursive: true })

        writeFileSync(path.join(root, 'tools/formal/mutation-queue/check.mjs'), '')
        writeFileSync(
            path.join(root, 'tools/formal/mutation-queue/model.mjs'),
            "const q = load('@/lib/cache/mutation-queue')\n",
        )
        writeFileSync(
            path.join(root, 'lib/cache/mutation-queue.ts'),
            "export const VERSION = 1\nimport { helper } from '@/lib/helper'\nexport const run = helper\n",
        )
        writeFileSync(
            path.join(root, 'lib/helper.ts'),
            "export const TAG = 'x'\nimport { leaf } from './leaf'\nexport const helper = leaf\n",
        )
        writeFileSync(path.join(root, 'lib/leaf.ts'), 'export const leaf = () => true\n')

        writeFileSync(path.join(root, 'tools/formal/new-unmapped/check.mjs'), '')
        writeFileSync(
            path.join(root, 'supabase/functions/api/index.ts'),
            "export const ROUTE = 'api'\nconst f = new URL('../../../tests/fixtures/data.json', import.meta.url)\n",
        )
        writeFileSync(path.join(root, 'tests/fixtures/data.json'), '{}')

        const leafScope = computeCiScope({
            event: 'pull_request',
            changedFiles: ['lib/leaf.ts'],
            root,
        })
        assert.deepEqual(leafScope.formalSuites, ['mutation-queue', 'new-unmapped'])
        assert.equal(leafScope.formalNeedsJava, true)

        const uiScope = computeCiScope({
            event: 'pull_request',
            changedFiles: ['components/Button.tsx'],
            root,
        })
        assert.equal(uiScope.edge, false)
        assert.deepEqual(uiScope.formalSuites, ['new-unmapped'])

        const fixtureScope = computeCiScope({
            event: 'pull_request',
            changedFiles: ['tests/fixtures/data.json'],
            root,
        })
        assert.equal(fixtureScope.edge, true)
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test('scopes a change inside one Edge function to its importers and runs every Edge check otherwise', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pancake-ci-edge-'))
    try {
        for (const [file, source] of Object.entries({
            'supabase/functions/lineup/index.ts': "import { place } from './place.ts'\nplace()\n",
            'supabase/functions/lineup/place.ts': 'export const place = () => 1\n',
            'supabase/functions/lineup/place.test.ts': "import { place } from './place.ts'\n",
            'supabase/functions/lineup/unused.ts': 'export {}\n',
            'supabase/functions/waivers/index.ts': "import { place } from '../lineup/place.ts'\nplace()\n",
            'supabase/functions/waivers/index.test.ts': "import './index.ts'\n",
            'supabase/functions/scores/index.ts': "import { retry } from '../_shared/retry.ts'\nimport { gone } from '../../../lib/gone.ts'\n",
            'supabase/functions/scores/index.test.ts': "import './index.ts'\nconst day = (name: string) => Deno.readTextFile(`tests/fixtures/scores/${name}.json`)\nconst old = Deno.readTextFile('tests/fixtures/gone.json')\n",
            'supabase/functions/_shared/retry.ts': 'export const retry = () => 1\n',
            'tests/fixtures/scores/day.json': '{}\n',
        })) {
            mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
            writeFileSync(path.join(root, file), source)
        }
        const scope = (changedFiles, env = {}) => computeCiScope({ changedFiles, root, env })

        const shared = scope(['supabase/functions/lineup/place.ts', 'app/index.tsx'])
        assert.equal(shared.edgeMode, 'selected')
        assert.deepEqual(shared.edgeFiles, ['supabase/functions/lineup/place.test.ts', 'supabase/functions/waivers/index.test.ts'])
        assert.deepEqual(shared.edgeEntrypoints, ['supabase/functions/lineup/index.ts', 'supabase/functions/waivers/index.ts'])

        for (const changed of [
            ['supabase/functions/_shared/retry.ts'],
            ['supabase/functions/lineup/place.ts', 'supabase/functions/lineup/unused.ts'],
            ['supabase/functions/lineup/deleted.ts'],
            ['supabase/functions/lineup/place.ts', 'supabase/config.toml'],
            ['tests/fixtures/scores/day.json'],
            ['tests/fixtures/gone.json'],
            ['lib/gone.ts'],
        ]) assert.deepEqual([scope(changed).edge, scope(changed).edgeMode], [true, 'full'], changed.join(', '))
        assert.equal(scope(['supabase/functions/lineup/place.ts'], { PANCAKE_CI_TEST_SELECTION: 'full' }).edgeMode, 'full')
        assert.equal(scope(['app/index.tsx']).edge, false)
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})
