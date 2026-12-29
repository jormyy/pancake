#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { config, rulesAt } from './extract.mjs'
import { unreachableRuns } from './reachability.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../..')
const fail = (message) => {
    console.error(message)
    process.exit(1)
}

const parsePositiveInt = (raw) => {
    if (raw === undefined || raw === null || !/^[1-9]\d*$/.test(String(raw))) return null
    return Number(raw)
}

export function parseWorkQueueArgs(argv, env = process.env, cpus = availableParallelism()) {
    const only = argv.find((arg) => arg.startsWith('--run='))?.slice(6) ?? null
    const install = argv.includes('--install')
    const includeReplays = argv.includes('--replays') || argv.includes('--all')
    let explicitJobs = null
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index]
        if (token.startsWith('--jobs=')) {
            explicitJobs = parsePositiveInt(token.slice(7))
            if (explicitJobs === null) throw new Error(`Invalid --jobs value: ${token}`)
        } else if (token === '--jobs' || token === '-j') {
            explicitJobs = parsePositiveInt(argv[index + 1])
            if (explicitJobs === null) throw new Error(`Invalid ${token} value: ${argv[index + 1] ?? ''}`)
            index += 1
        }
    }
    const envJobs = parsePositiveInt(env.PANCAKE_WORK_QUEUE_JOBS)
    const defaultJobs = Math.max(1, Math.min(2, Math.floor(cpus / 2) || 1))
    return {
        only,
        install,
        includeReplays,
        jobs: explicitJobs ?? envJobs ?? defaultJobs,
    }
}

export function selectWorkQueueRuns(runs, { only = null, includeReplays = false } = {}) {
    if (only) {
        const matched = runs.filter((run) => run.name === only)
        if (!matched.length) throw new Error(`Unknown work-queue run "${only}".`)
        return { selected: matched, skippedReplays: 0 }
    }
    if (includeReplays) return { selected: runs, skippedReplays: 0 }
    const selected = runs.filter((run) => !run.rev)
    return { selected, skippedReplays: runs.length - selected.length }
}

const fixes = {
    LivePollFirst:
        "live-poll stayed due while a worker slot was free. Claim live-poll first in private.work_claim (ORDER BY CASE WHEN item.kind='live-poll' THEN 0 ELSE 1 END, ...) and keep the public.dispatch_work loop limit (EXIT WHEN v_count>=N) above an inline SQL burst.",
    BackgroundKindsRun:
        'a due kind went unclaimed for more than FairBound dispatches. Rotate background kinds by private.work_kinds.last_claimed_at in private.work_claim, put empty matchup-forecasts in the background class, and let only work with real input go ahead of it.',
    StalledLivePollRetries:
        'a lost live-poll invocation was not claimed again within StallBound dispatches. Call private.release_stalled_live_poll() in public.dispatch_work before claiming, so a live-poll that never started or stopped renewing is due at once.',
    NoItemRunsTwice:
        'a stale invocation acted on the retry of its item. Keep the lease_token=p_token fence in private.work_finish.',
}

const value = (block, name) => {
    const hit = block.match(new RegExp(String.raw`/\\ ${name} = ([\s\S]*?)(?=\n/\\ |$)`))
    return hit ? hit[1].replace(/\s+/g, ' ').trim() : ''
}
const waits = (text) =>
    [...text.matchAll(/"([^"]+)" :> (\d+)/g)]
        .filter((hit) => hit[2] !== '0')
        .map((hit) => `${hit[1]} waited ${hit[2]}`)
const story = (output) =>
    output
        .split(/\n(?=State \d+:)/)
        .filter((block) => block.startsWith('State '))
        .map((block) => {
            const number = block.match(/^State (\d+):/)[1]
            if (number === '1') return '  1. start.'
            const claims = [...value(block, 'lastClaims').matchAll(/"([^"]+)"/g)].map(
                (hit) => hit[1],
            )
            const counted = Object.entries(
                claims.reduce((all, kind) => ({ ...all, [kind]: (all[kind] ?? 0) + 1 }), {}),
            )
                .map(([kind, count]) => (count > 1 ? `${kind} x${count}` : kind))
                .join(', ')
            const late = waits(value(block, 'wait'))
            return `  ${number}. ${value(block, 'holders')} long worker(s) hold slots; claimed ${counted || 'nothing'}; live-poll ${value(block, 'lp').replaceAll('"', '')}${value(block, 'lpGap') !== '0' ? `, ${value(block, 'lpGap')} dispatch(es) since it was lost` : ''}${late.length ? `; ${late.join(', ')}` : ''}${value(block, 'twice') === 'TRUE' ? '; the lost invocation woke and finished the retry' : ''}.`
        })
        .join('\n')

const runTlc = (java, args) =>
    new Promise((resolve) => {
        const chunks = []
        const child = spawn(java, args, { cwd: here, stdio: ['ignore', 'pipe', 'pipe'] })
        child.stdout.on('data', (chunk) => chunks.push(chunk))
        child.stderr.on('data', (chunk) => chunks.push(chunk))
        child.on('error', (error) => {
            chunks.push(Buffer.from(`${error.message}\n`))
            resolve({ status: 1, output: Buffer.concat(chunks).toString('utf8') })
        })
        child.on('close', (code) => {
            resolve({ status: code ?? 1, output: Buffer.concat(chunks).toString('utf8') })
        })
    })

async function ensureJar(jar, tlc, install) {
    if (install && !existsSync(jar)) {
        mkdirSync(path.dirname(jar), { recursive: true })
        const response = await fetch(tlc.url)
        if (!response.ok) fail(`TLC download failed: ${response.status}`)
        const buffer = Buffer.from(await response.arrayBuffer())
        const digest = createHash('sha256').update(buffer).digest('hex')
        if (digest !== tlc.sha256)
            fail(`Downloaded TLC has sha256 ${digest}; expected TLC ${tlc.version} ${tlc.sha256}.`)
        const temp = `${jar}.${process.pid}.${Date.now()}.tmp`
        writeFileSync(temp, buffer)
        renameSync(temp, jar)
    }
    if (!existsSync(jar))
        fail(`TLC ${tlc.version} is missing at ${jar}. Rerun with --install, or set TLA2TOOLS.`)
    const digest = createHash('sha256').update(readFileSync(jar)).digest('hex')
    if (digest !== tlc.sha256)
        fail(`${jar} has sha256 ${digest}; expected TLC ${tlc.version} ${tlc.sha256}.`)
}

function fileSet(files) {
    const hash = createHash('sha256')
    for (const file of [...files].sort()) {
        const full = path.join(repo, file)
        if (!existsSync(full))
            fail(`Covered file ${file} is missing. Recheck the model and coverage.json.`)
        const digest = createHash('sha256').update(readFileSync(full)).digest('hex')
        hash.update(`${file}\0${digest}\n`)
    }
    return hash.digest('hex')
}

async function main() {
    const coveragePath = path.join(here, 'coverage.json')
    const coverage = JSON.parse(readFileSync(coveragePath, 'utf8'))
    const filesSha256 = fileSet(coverage.files)
    if (process.argv.includes('--record-files')) {
        if (process.argv.length !== 3) fail('Run --record-files separately from model checks.')
        writeFileSync(coveragePath, `${JSON.stringify({ ...coverage, filesSha256 }, null, 2)}\n`)
        console.log(`Recorded ${coverage.files.length} covered files (${filesSha256}).`)
        return
    }
    if (filesSha256 !== coverage.filesSha256) {
        fail(
            'Covered queue files differ from filesSha256 in tools/formal/work-queue/coverage.json. Review WorkQueue.tla and extract.mjs against the listed files, then run with --record-files and check again.',
        )
    }

    const tlc = coverage.tlc
    const jar =
        process.env.TLA2TOOLS ??
        path.join(homedir(), '.cache/pancake-formal', `tla2tools-${tlc.version}`, 'tla2tools.jar')

    let parsed
    try {
        parsed = parseWorkQueueArgs(process.argv.slice(2))
    } catch (error) {
        fail(error instanceof Error ? error.message : String(error))
    }

    let selection
    try {
        selection = selectWorkQueueRuns(coverage.runs, parsed)
    } catch (error) {
        fail(error instanceof Error ? error.message : String(error))
    }

    const originMainPresent =
        spawnSync('git', ['rev-parse', '--verify', 'origin/main'], { cwd: repo }).status === 0
    // Always verify revision reachability across all configured runs even when historical replays
    // are skipped, so a PR cannot break main's full replay run with an unreachable rev.
    const reachabilityRuns = parsed.only ? selection.selected : coverage.runs
    const blocked = new Map(
        unreachableRuns(reachabilityRuns, {
            originMainPresent,
            commitExists: (rev) =>
                spawnSync('git', ['cat-file', '-e', `${rev}^{commit}`], { cwd: repo }).status === 0,
            isAncestor: (rev) =>
                spawnSync('git', ['merge-base', '--is-ancestor', rev, 'origin/main'], { cwd: repo })
                    .status === 0,
        }).map((problem) => [problem.name, problem.reason]),
    )
    if (blocked.size) {
        for (const [name, reason] of blocked) console.log(`FAIL ${name}: ${reason}`)
        process.exit(1)
    }

    await ensureJar(jar, tlc, parsed.install)

    const java = [
        process.env.JAVA,
        'java',
        '/opt/homebrew/opt/openjdk@21/bin/java',
        '/opt/homebrew/opt/openjdk/bin/java',
    ]
        .filter(Boolean)
        .find((candidate) => spawnSync(candidate, ['-version']).status === 0)
    if (!java) fail('Java 11 or later is required. Set JAVA to a java binary.')

    const scratch = mkdtempSync(path.join(tmpdir(), 'pancake-work-queue-'))
    let failed = false
    const cpus = Math.max(1, availableParallelism())
    const concurrency = Math.min(parsed.jobs, Math.max(1, selection.selected.length))
    const tlcWorkers = String(Math.max(1, Math.floor(cpus / concurrency)))

    try {
        let cursor = 0
        const results = new Array(selection.selected.length)
        const workers = Array.from({ length: concurrency }, async () => {
            while (cursor < selection.selected.length) {
                const index = cursor
                cursor += 1
                const run = selection.selected[index]
                let rules
                try {
                    rules = rulesAt(run.rev ?? null)
                } catch (error) {
                    results[index] = {
                        ok: false,
                        lines: [`FAIL ${run.name}: ${error.message}`],
                    }
                    continue
                }
                const scenario = coverage.scenarios[run.scenario]
                const cfg = path.join(scratch, `${run.name}.cfg`)
                writeFileSync(cfg, config({ ...rules, ...run.mutate }, scenario, run.invariants))
                // TLC extracts standard modules by name and deletes them on JVM exit.
                const javaTmp = mkdtempSync(path.join(scratch, 'tlc-'))
                const result = await runTlc(java, [
                    `-Djava.io.tmpdir=${javaTmp}`,
                    '-XX:+UseParallelGC',
                    '-cp',
                    jar,
                    'tlc2.TLC',
                    '-workers',
                    tlcWorkers,
                    '-nowarning',
                    '-metadir',
                    path.join(scratch, run.name),
                    '-config',
                    cfg,
                    'WorkQueue.tla',
                ])
                const output = result.output
                const violated = output.match(/Invariant (\w+) is violated/)?.[1] ?? null
                const passed = result.status === 0 && output.includes('No error has been found')
                const states = output.match(/(\d+) distinct states found, 0 states left on queue/)?.[1]
                const last = output.split(/\n(?=State \d+:)/).at(-1)
                const starved = run.starved
                    ? new RegExp(`"${run.starved}" :> ${scenario.FairBound + 1}\\b`).test(
                          value(last ?? '', 'wait'),
                      )
                    : true
                const ok = run.expect === 'pass' ? passed : violated === run.expect && starved
                const source = `${run.rev ? `rules at ${run.rev}` : 'rules in this tree'}${run.mutate ? ` with ${JSON.stringify(run.mutate)}` : ''}`
                const expected =
                    run.expect === 'pass'
                        ? 'no violation'
                        : `${run.expect} violated${run.starved ? ` by ${run.starved}` : ''}`
                const lines = [
                    `${ok ? 'ok' : 'FAIL'} ${run.name} (${source}): ${passed ? `no violation in ${states} states` : violated ? `${violated} violated` : 'TLC error'} (expected ${expected})`,
                ]
                if (violated) {
                    lines.push(story(output))
                    lines.push(
                        `  ${violated}: ${fixes[violated]}${run.fixedBy ? ` History: ${run.fixedBy} fixed this.` : ''}`,
                    )
                }
                if (!passed && !violated) lines.push(output)
                results[index] = { ok, lines }
            }
        })
        await Promise.all(workers)
        for (const entry of results) {
            if (!entry.ok) failed = true
            for (const line of entry.lines) console.log(line)
        }
        if (selection.skippedReplays > 0) {
            console.log(
                `skipped ${selection.skippedReplays} historical replay(s) (pass --replays to run them)`,
            )
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true })
    }

    process.exit(failed ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await main()
}
