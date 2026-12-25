import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parseWorkQueueArgs, selectWorkQueueRuns } from './check.mjs'

const coverage = JSON.parse(readFileSync(new URL('./coverage.json', import.meta.url), 'utf8'))

test('default work-queue mode runs current-tree and unfenced checks while skipping historical replays', () => {
    const parsed = parseWorkQueueArgs([], {}, 8)
    assert.equal(parsed.includeReplays, false)
    assert.equal(parsed.only, null)

    const { selected, skippedReplays } = selectWorkQueueRuns(coverage.runs, parsed)
    assert.deepEqual(
        selected.map((run) => run.name),
        ['current', 'current-empty-forecasts', 'current-bulk-backlog', 'unfenced-finish'],
    )
    assert.equal(skippedReplays, 5)
})

test('--replays includes every historical replay and --run selects a specific replay directly', () => {
    const full = selectWorkQueueRuns(coverage.runs, parseWorkQueueArgs(['--replays'], {}, 8))
    assert.equal(full.selected.length, coverage.runs.length)
    assert.equal(full.skippedReplays, 0)

    const targeted = selectWorkQueueRuns(
        coverage.runs,
        parseWorkQueueArgs(['--run=e7bddbc4-strict-due-order'], {}, 8),
    )
    assert.deepEqual(
        targeted.selected.map((run) => run.name),
        ['e7bddbc4-strict-due-order'],
    )
    assert.equal(targeted.skippedReplays, 0)

    assert.throws(
        () => selectWorkQueueRuns(coverage.runs, parseWorkQueueArgs(['--run=nonexistent'], {}, 8)),
        /Unknown work-queue run/,
    )
})
