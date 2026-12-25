import assert from 'node:assert/strict'
import test from 'node:test'
import {
    argsForSuite,
    discoverFormalChecks,
    parseFormalArgs,
    runFormalChecks,
    selectFormalChecks,
} from './check-all.mjs'

test('discovers all formal suites and validates --suites selection', () => {
    const discovered = discoverFormalChecks()
    assert.deepEqual(discovered, [
        'lock-order',
        'mutation-queue',
        'trade-roster-holds',
        'waiver-run',
        'work-queue',
    ])
    assert.deepEqual(selectFormalChecks(discovered, null), discovered)
    assert.deepEqual(selectFormalChecks(discovered, 'all'), discovered)
    assert.deepEqual(selectFormalChecks(discovered, 'work-queue, lock-order, work-queue'), [
        'lock-order',
        'work-queue',
    ])
    assert.throws(() => selectFormalChecks(discovered, ''), /Empty --suites/)
    assert.throws(() => selectFormalChecks(discovered, 'nope'), /Unknown formal suite/)
})

test('forwards --replays only to work-queue and preserves --install and extra args', () => {
    const parsed = parseFormalArgs(['--install', '--replays', '--suites=lock-order,work-queue', '--jobs=2', '--depth', '4'], {}, 8)
    assert.equal(parsed.jobs, 2)
    assert.equal(parsed.install, true)
    assert.equal(parsed.replays, true)
    assert.deepEqual(argsForSuite('work-queue', parsed), ['--install', '--replays', '--depth', '4'])
    assert.deepEqual(argsForSuite('lock-order', parsed), ['--install', '--depth', '4'])
    assert.throws(() => parseFormalArgs(['--jobs=0'], {}, 8), /Invalid --jobs/)
})

test('runs selected formal checks in parallel starting with longest suites, preinstalls TLC once, and caps work-queue on <4 CPUs', async () => {
    const lines = []
    const outputs = []
    const started = []
    const seenEnv = new Map()
    const seenArgs = new Map()
    let preinstallCount = 0
    let active = 0
    let maxActive = 0
    const pending = []

    const code = await runFormalChecks(['--install', '--replays', '--suites=lock-order,waiver-run,work-queue', '--jobs=2'], {
        cpus: 2,
        env: {},
        preinstall: async (_dir, selected) => {
            preinstallCount += 1
            assert.deepEqual(selected, ['lock-order', 'waiver-run', 'work-queue'])
        },
        run: async (_script, args, ctx) => {
            started.push(ctx.name)
            seenArgs.set(ctx.name, args)
            seenEnv.set(ctx.name, ctx.env.PANCAKE_WORK_QUEUE_JOBS)
            active += 1
            maxActive = Math.max(maxActive, active)
            await new Promise((resolve) => {
                const timer = setTimeout(resolve, 150)
                pending.push(() => {
                    clearTimeout(timer)
                    resolve()
                })
                if (pending.length === 2 || started.length === 3) {
                    pending.splice(0).forEach((done) => done())
                }
            })
            active -= 1
            return {
                status: ctx.name === 'waiver-run' ? 1 : 0,
                output: `log:${ctx.name}\n`,
            }
        },
        log: (line) => {
            lines.push(line)
            outputs.push(line)
        },
        writeOutput: (text) => outputs.push(text.trimEnd()),
    })

    assert.equal(code, 1)
    assert.equal(preinstallCount, 1)
    assert.equal(maxActive, 2)
    assert.equal(started[0], 'work-queue')
    assert.deepEqual(seenArgs.get('work-queue'), ['--install', '--replays'])
    assert.deepEqual(seenArgs.get('lock-order'), ['--install'])
    assert.equal(seenEnv.get('work-queue'), '1')
    assert.equal(lines.at(-1), 'FAIL waiver-run')
    for (const suite of ['lock-order', 'waiver-run', 'work-queue']) {
        const at = outputs.indexOf(`log:${suite}`)
        assert.ok(at > 0, `expected output for ${suite}`)
        assert.equal(outputs[at - 1], `== ${suite}`)
    }
})
