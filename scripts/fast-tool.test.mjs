import assert from 'node:assert/strict'
import test from 'node:test'
import { parseSemver, resolveFastCommand, supportsBun15 } from './fast-tool.mjs'

test('parses Bun versions and requires 1.5.0 or newer for native check and lint', () => {
    assert.deepEqual(parseSemver('1.5.0\n'), { major: 1, minor: 5, patch: 0 })
    assert.equal(supportsBun15('1.4.5'), false)
    assert.equal(supportsBun15('1.5.0'), true)
    assert.equal(supportsBun15('2.0.0'), true)
    assert.equal(supportsBun15(null), false)
})

test('uses bun check and bun lint on Bun 1.5+ and falls back to tsc and eslint locally', () => {
    const bunCheck = resolveFastCommand('check', ['tsconfig.json'], { bunVersion: parseSemver('1.5.0'), env: {} })
    assert.equal(bunCheck.tool, 'bun')
    assert.deepEqual(bunCheck.args, ['check', '--no-script', '-p', 'tsconfig.json'])

    const tscFallback = resolveFastCommand('check', ['tsconfig.json'], { bunVersion: null, env: {} })
    assert.equal(tscFallback.tool, 'tsc')
    assert.deepEqual(tscFallback.args, ['-p', 'tsconfig.json', '--noEmit'])

    const bunLint = resolveFastCommand('lint', ['app', '--max-warnings=0'], { bunVersion: parseSemver('1.5.0'), env: {} })
    assert.equal(bunLint.tool, 'bun')
    assert.deepEqual(bunLint.args, ['lint', '--no-script', 'app', '--max-warnings=0'])

    const eslintFallback = resolveFastCommand('lint', ['app', '--max-warnings=0'], {
        bunVersion: parseSemver('1.5.0'),
        env: { PANCAKE_FORCE_LEGACY_TOOLS: '1' },
    })
    assert.equal(eslintFallback.tool, 'eslint')
    assert.deepEqual(eslintFallback.args, ['app', '--max-warnings=0'])
})

test('fails closed when PANCAKE_REQUIRE_BUN=1 is set without Bun 1.5+', () => {
    const missing = resolveFastCommand('check', ['tsconfig.json'], {
        bunVersion: parseSemver('1.4.2'),
        env: { PANCAKE_REQUIRE_BUN: '1' },
    })
    assert.match(missing.error ?? '', /requires Bun 1\.5\.0/)
})
