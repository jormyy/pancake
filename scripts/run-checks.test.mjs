import assert from 'node:assert/strict'
import test from 'node:test'
import { childEnvForConcurrency, defaultCheckJobs, parseRunChecksArgs, runChecks } from './run-checks.mjs'

const scripts = {
    'test:node': 'node --test',
    'test:python': 'python3 -m unittest',
    'test:a': 'node -e ""',
    'test:b': 'node -e ""',
}

const recorder = (statuses) => {
    const calls = []
    const lines = []
    return {
        calls,
        lines,
        run: (command, args) => {
            calls.push([command, ...args])
            return statuses[calls.length - 1] ?? 0
        },
        log: (line) => lines.push(line),
    }
}

test('a failing first step does not stop later steps', async () => {
    const harness = recorder([1, 0])
    assert.equal(await runChecks(['--jobs=1', 'test:node', 'test:python'], harness.run, harness.log, scripts), 1)
    assert.deepEqual(harness.calls, [['npm', 'run', 'test:node'], ['npm', 'run', 'test:python']])
})

test('exits 1 when any step fails and 0 when all pass', async () => {
    const green = recorder([0, 0])
    assert.equal(await runChecks(['--jobs=1', 'test:node', 'test:python'], green.run, green.log, scripts), 0)
    const red = recorder([0, 3])
    assert.equal(await runChecks(['--jobs=1', 'test:node', 'test:python'], red.run, red.log, scripts), 1)
})

test('forwards args after -- to the last step only', async () => {
    const harness = recorder([0, 0])
    assert.equal(
        await runChecks(['--jobs=1', 'test:node', 'test:python', '--', '--install', '--flag'], harness.run, harness.log, scripts),
        0,
    )
    assert.deepEqual(harness.calls, [
        ['npm', 'run', 'test:node'],
        ['npm', 'run', 'test:python', '--', '--install', '--flag'],
    ])
})

test('forwarded test arguments reach only test:node in the npm test order', async () => {
    const harness = recorder([0, 0, 0])
    const all = { 'test:vitest': 'vitest run', ...scripts }
    assert.equal(
        await runChecks(['--jobs=1', 'test:vitest', 'test:python', 'test:node', '--', '--test-name-pattern=run-checks'], harness.run, harness.log, all),
        0,
    )
    assert.deepEqual(harness.calls, [
        ['npm', 'run', 'test:vitest'],
        ['npm', 'run', 'test:python'],
        ['npm', 'run', 'test:node', '--', '--test-name-pattern=run-checks'],
    ])
})

test('summarizes every step', async () => {
    const harness = recorder([2, 0])
    await runChecks(['--jobs=1', 'test:node', 'test:python'], harness.run, harness.log, scripts)
    assert.deepEqual(harness.lines, [
        'RUN npm run test:node',
        'FAIL test:node (exit 2)',
        'RUN npm run test:python',
        'PASS test:python',
    ])
})

test('prints usage and exits 2 with no steps or invalid jobs', async () => {
    const empty = recorder([])
    assert.equal(await runChecks([], empty.run, empty.log, scripts), 2)
    assert.deepEqual(empty.calls, [])
    assert.match(empty.lines[0], /^Usage: node scripts\/run-checks\.mjs/)

    const badJobs = recorder([])
    assert.equal(await runChecks(['--jobs=0', 'test:node'], badJobs.run, badJobs.log, scripts), 2)
    assert.deepEqual(badJobs.calls, [])
    assert.match(badJobs.lines[0], /^Usage: node scripts\/run-checks\.mjs/)
})

test('reports a missing or empty script without running it and continues', async () => {
    const harness = recorder([0])
    const lookup = { ...scripts, 'test:blank': '   ' }
    assert.equal(
        await runChecks(['--jobs=1', 'test:missing', 'test:blank', 'test:node'], harness.run, harness.log, lookup),
        1,
    )
    assert.deepEqual(harness.calls, [['npm', 'run', 'test:node']])
    assert.deepEqual(harness.lines, [
        'FAIL test:missing (missing script)',
        'FAIL test:blank (empty script)',
        'RUN npm run test:node',
        'PASS test:node',
    ])
})

test('runs steps concurrently up to --jobs, buffers output per step, and forwards -- to last step only', async () => {
    const lines = []
    const emitted = []
    const calls = new Map()
    let active = 0
    let maxActive = 0
    const pending = []

    const run = async (command, args, ctx) => {
        calls.set(ctx.step, [command, ...args])
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => {
            const timer = setTimeout(resolve, 150)
            pending.push(() => {
                clearTimeout(timer)
                resolve(undefined)
            })
            if (pending.length === 2) {
                // Release both in-flight workers once concurrency reaches 2 to prove parallel overlap.
                pending.splice(0).forEach((done) => done())
            }
        })
        active -= 1
        return {
            status: ctx.step === 'test:python' ? 1 : 0,
            output: `out:${ctx.step}\n`,
        }
    }

    const code = await runChecks(
        ['--jobs=2', 'test:node', 'test:python', 'test:a', 'test:b', '--', '--flag'],
        run,
        (line) => {
            lines.push(line)
            emitted.push(line)
        },
        scripts,
        {
            cpus: 8,
            env: {},
            writeOutput: (text) => emitted.push(text.trimEnd()),
        },
    )

    assert.equal(code, 1)
    assert.equal(maxActive, 2)
    assert.deepEqual(calls.get('test:node'), ['npm', 'run', 'test:node'])
    assert.deepEqual(calls.get('test:b'), ['npm', 'run', 'test:b', '--', '--flag'])
    // Each step's RUN, buffered output, and PASS/FAIL stay contiguous in parallel mode.
    for (const [step, statusLine] of [
        ['test:node', 'PASS test:node'],
        ['test:python', 'FAIL test:python (exit 1)'],
        ['test:a', 'PASS test:a'],
        ['test:b', 'PASS test:b'],
    ]) {
        const outAt = emitted.indexOf(`out:${step}`)
        assert.ok(outAt > 0, `expected buffered output for ${step}`)
        assert.match(emitted[outAt - 1], new RegExp(`^RUN npm run ${step}\\b`))
        assert.equal(emitted[outAt + 1], statusLine)
    }
    assert.equal(lines.filter((line) => line.startsWith('PASS ')).length, 3)
    assert.equal(lines.filter((line) => line.startsWith('FAIL ')).length, 1)
})

test('derives default job cap and divides nested concurrency budgets', () => {
    assert.equal(defaultCheckJobs({}, 8), 4)
    assert.equal(defaultCheckJobs({}, 2), 2)
    assert.equal(defaultCheckJobs({ PANCAKE_CHECK_JOBS: '3' }, 8), 3)
    assert.equal(parseRunChecksArgs(['-j', '3', 'test:node'], {}, 8).jobs, 3)

    const nested = childEnvForConcurrency({}, 4, 8)
    assert.equal(nested.PANCAKE_CHECK_JOBS, '2')
    assert.equal(nested.PANCAKE_FORMAL_JOBS, '2')

    const tightened = childEnvForConcurrency({ PANCAKE_CHECK_JOBS: '1', PANCAKE_FORMAL_JOBS: '3' }, 2, 8)
    assert.equal(tightened.PANCAKE_CHECK_JOBS, '1')
    assert.equal(tightened.PANCAKE_FORMAL_JOBS, '3')
})
