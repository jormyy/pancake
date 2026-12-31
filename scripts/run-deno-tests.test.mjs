import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultEdgeJobs, packEdgeTestBatches, runDenoTestBatches } from './run-deno-tests.mjs'

test('packEdgeTestBatches preserves every file and separates known heavy Edge tests', () => {
    const files = [
        'supabase/functions/_shared/cdnGameFetch.test.ts',
        'supabase/functions/live-poll/checkpoint.test.ts',
        'supabase/functions/live-poll/runner.test.ts',
        'supabase/functions/refresh-views/scheduled.test.ts',
        'supabase/functions/api/a.test.ts',
        'supabase/functions/api/b.test.ts',
        'supabase/functions/api/c.test.ts',
        'supabase/functions/api/d.test.ts',
    ]
    const batches = packEdgeTestBatches(files, 4)
    assert.equal(batches.length, 4)
    assert.deepEqual(batches.flat().sort(), [...files].sort())

    // The four heaviest files must each occupy a distinct worker process.
    const heavy = new Set([
        'supabase/functions/_shared/cdnGameFetch.test.ts',
        'supabase/functions/live-poll/checkpoint.test.ts',
        'supabase/functions/live-poll/runner.test.ts',
        'supabase/functions/refresh-views/scheduled.test.ts',
    ])
    for (const batch of batches) {
        const heavyCount = batch.filter((file) => heavy.has(file)).length
        assert.equal(heavyCount, 1, `expected 1 heavy file per worker, got ${heavyCount} in ${batch.join(', ')}`)
    }
})

test('runDenoTestBatches runs workers in parallel and propagates a worker failure', async () => {
    const invocations = []
    const output = []
    const status = await runDenoTestBatches(
        ['supabase/functions/a.test.ts', 'supabase/functions/b.test.ts', 'supabase/functions/c.test.ts'],
        ['test', '--no-check'],
        {
            jobs: 2,
            run: async (args) => {
                invocations.push(args)
                return args.includes('supabase/functions/b.test.ts')
                    ? { status: 1, output: 'failed b\n' }
                    : { status: 0, output: 'ok\n' }
            },
            writeOutput: (text) => { output.push(text) },
        },
    )
    assert.equal(status, 1)
    assert.equal(invocations.length, 2)
    assert.match(output.join(''), /failed b/)
    assert.equal(defaultEdgeJobs({ PANCAKE_EDGE_JOBS: '3' }, 8), 3)
    assert.equal(defaultEdgeJobs({}, 2), 2)
})
