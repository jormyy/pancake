import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./agent-docs-check.mjs', import.meta.url))

const fixture = async (files) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agent-docs-check-'))
  await writeFile(path.join(root, 'package.json'), JSON.stringify({
    scripts: { test: 'node --test', 'check:agent-docs': 'node scripts/agent-docs-check.mjs' },
  }))
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), content)
  }
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '-A'], { cwd: root })
  return root
}

const run = (root) => {
  try {
    return { status: 0, output: execFileSync(process.execPath, [script, root], { encoding: 'utf8', stdio: 'pipe' }) }
  } catch (error) {
    return { status: error.status, output: `${error.stdout}${error.stderr}` }
  }
}

test('accepts a clean fixture', async () => {
  const root = await fixture({
    'README.md': 'Run `npm run test` and open `scripts/helper.mjs`.\nSee [the guide](docs/guide.md) and https://example.com/a:b.\nUse `npm run <script>` as a placeholder.\n',
    'scripts/helper.mjs': "console.log('npm run check:agent-docs')\n",
    'docs/guide.md': '# Guide\n',
  })
  try {
    assert.deepEqual(run(root), { status: 0, output: '' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('rejects a missing npm script whose name contains colons', async () => {
  const colonDead = ['test', 'nodex'].join(':')
  const dbDead = ['test', 'db', 'typo'].join(':')
  const root = await fixture({
    'README.md': `Run \`npm run ${colonDead}\` or \`npm run ${dbDead}\`.\n`,
  })
  try {
    const result = run(root)
    assert.notEqual(result.status, 0)
    assert.ok(result.output.includes(`README.md:1: unknown npm script "${colonDead}"`))
    assert.ok(result.output.includes(`README.md:1: unknown npm script "${dbDead}"`))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

const deadCommand = ['npm', 'run'].join(' ')

test('rejects a missing path, a missing npm script, and a dead invocation in a helper', async () => {
  const root = await fixture({
    'README.md': `Open \`scripts/missing.mjs\` and run \`${deadCommand} ghost\`.\nSee [absent](docs/absent.md).\n`,
    'scripts/helper.mjs': `console.log('${deadCommand} absent-script')\n`,
  })
  try {
    const result = run(root)
    assert.notEqual(result.status, 0)
    assert.match(result.output, /README\.md:1: missing path "scripts\/missing\.mjs"/)
    assert.match(result.output, /README\.md:1: unknown npm script "ghost"/)
    assert.match(result.output, /README\.md:2: missing path "docs\/absent\.md"/)
    assert.match(result.output, /scripts\/helper\.mjs:1: unknown npm script "absent-script"/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
