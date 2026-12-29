import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
    appendFileSync,
    cpSync,
    mkdtempSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { parseWorkQueueArgs, selectWorkQueueRuns } from './check.mjs'

const coverage = JSON.parse(readFileSync(new URL('./coverage.json', import.meta.url), 'utf8'))

test('queue coverage records without Git history and rejects missing, renamed or edited files', (t) => {
    const root = mkdtempSync(path.join(tmpdir(), 'work-queue-coverage-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const suite = path.join(root, 'tools/formal/work-queue')
    cpSync(import.meta.dirname, suite, { recursive: true })
    for (const file of coverage.files) {
        cpSync(path.resolve(import.meta.dirname, '../../..', file), path.join(root, file))
    }
    const manifest = path.join(suite, 'coverage.json')
    const run = (arg) =>
        spawnSync(process.execPath, [path.join(suite, 'check.mjs'), arg], {
            cwd: root,
            encoding: 'utf8',
            env: { ...process.env, TLA2TOOLS: path.join(root, 'not-installed.jar') },
        })

    writeFileSync(manifest, JSON.stringify({ ...coverage, filesSha256: undefined }))
    const recorded = run('--record-files')
    assert.equal(recorded.status, 0, recorded.stderr || recorded.stdout)
    assert.deepEqual(JSON.parse(readFileSync(manifest, 'utf8')), coverage)

    const [file, ...rest] = coverage.files
    const original = path.join(root, file)
    renameSync(original, `${original}.bak`)
    const missing = run('--run=current')
    assert.equal(missing.status, 1)
    assert.ok(missing.stderr.includes(file), missing.stderr)

    writeFileSync(manifest, JSON.stringify({ ...coverage, files: [`${file}.bak`, ...rest] }))
    const renamed = run('--run=current')
    assert.equal(renamed.status, 1)
    assert.match(renamed.stderr, /filesSha256/)

    writeFileSync(manifest, JSON.stringify(coverage))
    renameSync(`${original}.bak`, original)
    appendFileSync(original, '\n')
    const changed = run('--run=current')
    assert.equal(changed.status, 1)
    assert.match(changed.stderr, /filesSha256/)
})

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
