// Intent: a pull request may skip only the tests its diff cannot affect, and runs them all when unsure.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { changedSince, computeTestPlan } from './ci-test-plan.mjs'

const FILES = {
    'lib/retry.ts': 'export const retry = () => 1\n',
    'lib/sender.ts': "import { retry } from './retry'\nexport const send = () => retry()\n",
    'lib/other.ts': 'export const other = 2\n',
    'lib/untested.ts': 'export const untested = 3\n',
    'components/base.module.css': '.view { display: flex }\n',
    'components/Card.module.css': ".card { composes: view from './base.module.css' }\n",
    'components/Card.tsx': "import styles from './Card.module.css'\nexport const Card = () => styles.card\n",
    'core/src/index.ts': "export * from './year'\n",
    'core/src/year.ts': 'export const year = 2026\n',
    'core/cjs/index.js': "__exportStar(require('./year.js'), exports)\n",
    'core/cjs/year.js': 'exports.year = 2026\n',
    'scripts/tool.mjs': "import { spawnSync } from 'node:child_process'\nspawnSync('npm', ['run', 'lint'])\n",
    'public/agents.md': '# Agents\n',
    'assets/icons/home.png': '',
    'tests/fixtures/games/first.json': '{}\n',
    'package.json': '{}\n',
    'tests/helpers/session.ts': 'export {}\n',
    'tests/card.test.tsx': "import { Card } from '@/components/Card'\n",
    'tests/core.test.ts': "import { year } from '@pancake/core'\n",
    'tests/deleted-doc.test.ts': "const guide = readFileSync('docs/gone.md')\n",
    'tests/fixture.test.ts': 'const game = (name: string) => readFileSync(`tests/fixtures/games/${name}.json`)\n',
    'tests/icon.test.ts': "const icon = (src: string) => readFileSync(path.join(ROOT, 'assets', 'icons', src.replace(/^\\//, '')))\n",
    'tests/other.test.ts': "import { other } from '@/lib/other'\nimport './helpers/session'\nimport '../package.json'\n",
    'tests/public.test.ts': 'const page = (name: string) => readFileSync(`public${name}`)\n',
    'tests/retry.test.ts': "import { retry } from '@/lib/retry'\n",
    'tests/sender.test.ts': "import { send } from '@/lib/sender'\n",
    'tests/__snapshots__/other.test.ts.snap': '',
    'tests/folder.test.ts': "for (const file of readdirSync('app')) check(file)\n",
    'scripts/tool.test.mjs': "import './tool.mjs'\n",
}
const VITEST = ['card.test.tsx', 'core.test.ts', 'deleted-doc.test.ts', 'fixture.test.ts', 'folder.test.ts', 'icon.test.ts', 'other.test.ts', 'public.test.ts', 'retry.test.ts', 'sender.test.ts'].map((file) => `tests/${file}`)

function withRepo(run) {
    const root = mkdtempSync(path.join(tmpdir(), 'pancake-ci-test-plan-'))
    try {
        for (const [file, source] of Object.entries(FILES)) {
            mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
            writeFileSync(path.join(root, file), source)
        }
        return run(root)
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
}

test('selects the tests a change reaches, plus those that read whole folders or start programs', () => withRepo((root) => {
    for (const [changed, reached] of Object.entries({
        'lib/retry.ts': ['retry.test.ts', 'sender.test.ts'],
        'components/base.module.css': ['card.test.tsx'],
        'core/src/year.ts': ['core.test.ts'],
        'core/cjs/year.js': ['core.test.ts'],
        'tests/fixtures/games/first.json': ['fixture.test.ts'],
        'public/agents.md': ['public.test.ts'],
        'assets/icons/home.png': ['icon.test.ts'],
        'docs/gone.md': ['deleted-doc.test.ts'],
        'tests/__snapshots__/other.test.ts.snap': ['other.test.ts'],
        'tests/other.test.ts': ['other.test.ts'],
        'docs/notes.md': [],
    })) {
        const plan = computeTestPlan({ changedFiles: [changed], root, env: {} })
        assert.equal(plan.mode, 'selected', changed)
        assert.deepEqual(plan.vitestFiles, ['folder.test.ts', ...reached].map((file) => `tests/${file}`).sort(), changed)
        assert.deepEqual(plan.nodeFiles, ['scripts/tool.test.mjs'], changed)
    }
}))

test('runs every test when it cannot tell what a change affects', () => withRepo((root) => {
    for (const [reason, input] of Object.entries({
        'push to main': { event: 'push', changedFiles: ['lib/other.ts'] },
        'unreadable diff': { changedFiles: null },
        'empty diff': { changedFiles: [] },
        'file no test reaches': { changedFiles: ['lib/untested.ts'] },
        'file no test reaches beside one that is reached': { changedFiles: ['lib/other.ts', 'lib/untested.ts'] },
        'deleted file': { changedFiles: ['lib/gone.ts'] },
        'root configuration': { changedFiles: ['package.json'] },
        'workflow': { changedFiles: ['.github/workflows/ci.yml'] },
        'shared test helper': { changedFiles: ['tests/helpers/session.ts'] },
        'forced': { changedFiles: ['lib/other.ts'], env: { PANCAKE_CI_TEST_SELECTION: 'full' } },
    })) {
        const plan = computeTestPlan({ root, env: {}, ...input })
        assert.equal(plan.mode, 'full', reason)
        assert.deepEqual(plan.vitestFiles, VITEST, reason)
        assert.deepEqual(plan.nodeFiles, ['scripts/tool.test.mjs'], reason)
    }
}))

test('reads a renamed file as a deletion and an unknown commit as no diff', () => withRepo((root) => {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: root, encoding: 'utf8' }).trim()
    git('init', '-q')
    git('add', '.')
    git('commit', '-qm', 'base')
    const base = git('rev-parse', 'HEAD')
    git('mv', 'lib/other.ts', 'lib/é moved.ts')
    git('commit', '-qm', 'rename')
    const head = git('rev-parse', 'HEAD')

    assert.deepEqual(changedSince(base, head, root), ['lib/other.ts', 'lib/é moved.ts'])
    assert.equal(changedSince('0'.repeat(40), head, root), null)
    assert.equal(changedSince('', head, root), null)
}))

test('fails when a selected Vitest, Node or Python test fails', () => withRepo((root) => {
    const write = (file, source) => {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
        writeFileSync(path.join(root, file), source, { mode: 0o755 })
    }
    for (const file of ['ci-test-plan.mjs', 'run-checks.mjs']) copyFileSync(path.join(import.meta.dirname, file), path.join(root, 'scripts', file))
    const run = ({ vitest = 0, node = 'true', python = 0 }) => {
        write('node_modules/.bin/vitest', `#!/bin/sh\nexit ${vitest}\n`)
        write('scripts/tool.test.mjs', `import assert from 'node:assert'\nimport { spawnSync } from 'node:child_process'\nassert(spawnSync && ${node})\n`)
        write('package.json', JSON.stringify({ scripts: { 'test:python': `exit ${python}` } }))
        // Node skips a nested test run that inherits NODE_TEST_CONTEXT.
        const env = { ...process.env, PANCAKE_CI_TEST_SELECTION: '', NODE_TEST_CONTEXT: undefined }
        return spawnSync(process.execPath, ['scripts/ci-test-plan.mjs', '--files', 'lib/other.ts', '--run'], { cwd: root, env, encoding: 'utf8' }).status
    }
    assert.equal(run({}), 0)
    assert.equal(run({ vitest: 1 }), 1)
    assert.equal(run({ node: 'false' }), 1)
    assert.equal(run({ python: 1 }), 1)
}))
