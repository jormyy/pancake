import assert from 'node:assert/strict'
import test from 'node:test'
import { runChecks } from './run-checks.mjs'

const scripts = { 'test:node': 'node --test', 'test:python': 'python3 -m unittest' }

const recorder = statuses => {
    const calls = []
    const lines = []
    return {
        calls,
        lines,
        run: (command, args) => {
            calls.push([command, ...args])
            return statuses[calls.length - 1] ?? 0
        },
        log: line => lines.push(line),
    }
}

test('a failing first step does not stop later steps', () => {
    const harness = recorder([1, 0])
    assert.equal(runChecks(['test:node', 'test:python'], harness.run, harness.log, scripts), 1)
    assert.deepEqual(harness.calls, [['npm', 'run', 'test:node'], ['npm', 'run', 'test:python']])
})

test('exits 1 when any step fails and 0 when all pass', () => {
    const green = recorder([0, 0])
    assert.equal(runChecks(['test:node', 'test:python'], green.run, green.log, scripts), 0)
    const red = recorder([0, 3])
    assert.equal(runChecks(['test:node', 'test:python'], red.run, red.log, scripts), 1)
})

test('forwards args after -- to the last step only', () => {
    const harness = recorder([0, 0])
    assert.equal(runChecks(['test:node', 'test:python', '--', '--install', '--flag'], harness.run, harness.log, scripts), 0)
    assert.deepEqual(harness.calls, [
        ['npm', 'run', 'test:node'],
        ['npm', 'run', 'test:python', '--', '--install', '--flag'],
    ])
})

test('forwarded test arguments reach only test:node in the npm test order', () => {
    const harness = recorder([0, 0, 0])
    const all = { 'test:vitest': 'vitest run', ...scripts }
    assert.equal(runChecks(['test:vitest', 'test:python', 'test:node', '--', '--test-name-pattern=run-checks'], harness.run, harness.log, all), 0)
    assert.deepEqual(harness.calls, [
        ['npm', 'run', 'test:vitest'],
        ['npm', 'run', 'test:python'],
        ['npm', 'run', 'test:node', '--', '--test-name-pattern=run-checks'],
    ])
})

test('summarizes every step', () => {
    const harness = recorder([2, 0])
    runChecks(['test:node', 'test:python'], harness.run, harness.log, scripts)
    assert.deepEqual(harness.lines, [
        'RUN npm run test:node',
        'FAIL test:node (exit 2)',
        'RUN npm run test:python',
        'PASS test:python',
    ])
})

test('prints usage and exits 2 with no steps', () => {
    const harness = recorder([])
    assert.equal(runChecks([], harness.run, harness.log, scripts), 2)
    assert.deepEqual(harness.calls, [])
    assert.match(harness.lines[0], /^Usage: node scripts\/run-checks\.mjs/)
})

test('reports a missing or empty script without running it and continues', () => {
    const harness = recorder([0])
    const lookup = { ...scripts, 'test:blank': '   ' }
    assert.equal(runChecks(['test:missing', 'test:blank', 'test:node'], harness.run, harness.log, lookup), 1)
    assert.deepEqual(harness.calls, [['npm', 'run', 'test:node']])
    assert.deepEqual(harness.lines, [
        'FAIL test:missing (missing script)',
        'FAIL test:blank (empty script)',
        'RUN npm run test:node',
        'PASS test:node',
    ])
})
