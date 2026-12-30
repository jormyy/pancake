import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { computeTestPlan } from './ci-test-plan.mjs'

test('selects transitive reverse importers and explicit fixture references while skipping unrelated tests', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pancake-ci-test-plan-'))
    try {
        mkdirSync(path.join(root, 'lib'), { recursive: true })
        mkdirSync(path.join(root, 'tests/lib'), { recursive: true })
        mkdirSync(path.join(root, 'tests/fixtures'), { recursive: true })
        mkdirSync(path.join(root, 'scripts'), { recursive: true })
        mkdirSync(path.join(root, 'supabase/functions/fn-a'), { recursive: true })
        mkdirSync(path.join(root, 'supabase/functions/fn-b'), { recursive: true })

        writeFileSync(path.join(root, 'lib/retry.ts'), 'export const retry = () => 1\n')
        writeFileSync(path.join(root, 'lib/sender.ts'), "import { retry } from './retry'\nexport const send = () => retry()\n")
        writeFileSync(path.join(root, 'lib/unrelated.ts'), 'export const other = 2\n')
        writeFileSync(path.join(root, 'tests/fixtures/sample.json'), '{"ok":true}\n')

        writeFileSync(path.join(root, 'tests/lib/retry.test.ts'), "import { retry } from '@/lib/retry'\n")
        writeFileSync(path.join(root, 'tests/lib/sender.test.ts'), "import { send } from '@/lib/sender'\n")
        writeFileSync(path.join(root, 'tests/lib/unrelated.test.ts'), "import { other } from '@/lib/unrelated'\n")
        writeFileSync(path.join(root, 'tests/lib/fixture-reader.test.ts'), "const f = 'tests/fixtures/sample.json'\n")
        writeFileSync(path.join(root, 'tests/security-regression.test.ts'), 'export {}\n')
        writeFileSync(path.join(root, 'scripts/ci-scope.test.mjs'), 'export {}\n')
        writeFileSync(path.join(root, 'scripts/ci-test-plan.test.mjs'), 'export {}\n')
        writeFileSync(path.join(root, 'supabase/functions/fn-a/index.ts'), 'export const a = 1\n')
        writeFileSync(path.join(root, 'supabase/functions/fn-a/index.test.ts'), "import './index.ts'\n")
        writeFileSync(path.join(root, 'supabase/functions/fn-b/index.ts'), 'export const b = 2\n')
        writeFileSync(path.join(root, 'supabase/functions/fn-b/index.test.ts'), "import './index.ts'\n")

        const retryPlan = computeTestPlan({
            event: 'pull_request',
            changedFiles: ['lib/retry.ts'],
            root,
            env: {},
        })
        assert.equal(retryPlan.mode, 'selected')
        assert.deepEqual(retryPlan.vitestFiles, [
            'tests/lib/retry.test.ts',
            'tests/lib/sender.test.ts',
            'tests/security-regression.test.ts',
        ])
        assert.equal(retryPlan.vitestFiles.includes('tests/lib/unrelated.test.ts'), false)

        const fixturePlan = computeTestPlan({
            event: 'pull_request',
            changedFiles: ['tests/fixtures/sample.json'],
            root,
            env: {},
        })
        assert.equal(fixturePlan.mode, 'selected')
        assert.ok(fixturePlan.vitestFiles.includes('tests/lib/fixture-reader.test.ts'))

        const edgeFnPlan = computeTestPlan({
            event: 'pull_request',
            changedFiles: ['supabase/functions/fn-a/index.ts'],
            root,
            env: {},
        })
        assert.equal(edgeFnPlan.edgeMode, 'selected')
        assert.deepEqual(edgeFnPlan.edgeFiles, ['supabase/functions/fn-a/index.test.ts'])
        assert.deepEqual(edgeFnPlan.edgeEntrypoints, ['supabase/functions/fn-a/index.ts'])
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test('fails open to full suite on main push, global triggers, missing diff, and escape hatch env var', () => {
    for (const input of [
        { event: 'push', changedFiles: null, env: {} },
        { event: 'pull_request', changedFiles: null, env: {} },
        { event: 'pull_request', changedFiles: ['package.json'], env: {} },
        { event: 'pull_request', changedFiles: ['vitest.config.ts'], env: {} },
        { event: 'pull_request', changedFiles: ['tests/helpers/dom-setup.ts'], env: {} },
        { event: 'pull_request', changedFiles: ['lib/draft.ts'], env: { PANCAKE_CI_TEST_SELECTION: 'full' } },
    ]) {
        const plan = computeTestPlan(input)
        assert.equal(plan.mode, 'full', `expected full mode for ${JSON.stringify(input)}`)
        assert.equal(plan.vitestFiles.length, plan.inventoryCounts.vitest)
        assert.equal(plan.nodeFiles.length, plan.inventoryCounts.node)
        assert.equal(plan.edgeMode, 'full')
    }
})

test('explicit owners select migration, release, and Edge _shared full coverage on the real repo', () => {
    const migrationPlan = computeTestPlan({
        event: 'pull_request',
        changedFiles: ['supabase/migrations/20270116000000_example.sql'],
        env: {},
    })
    assert.equal(migrationPlan.mode, 'selected')
    assert.ok(migrationPlan.vitestFiles.includes('tests/release-history-attestations.test.ts'))
    assert.ok(migrationPlan.vitestFiles.includes('tests/release-edge-compatibility.test.ts'))
    assert.ok(migrationPlan.vitestFiles.includes('tests/rls-grants.test.ts'))
    assert.ok(migrationPlan.vitestFiles.length < migrationPlan.inventoryCounts.vitest)

    const sharedEdgePlan = computeTestPlan({
        event: 'pull_request',
        changedFiles: ['supabase/functions/_shared/notifications.ts'],
        env: {},
    })
    assert.equal(sharedEdgePlan.edgeMode, 'full')
    assert.equal(sharedEdgePlan.edgeFiles.length, sharedEdgePlan.inventoryCounts.edge)
})
