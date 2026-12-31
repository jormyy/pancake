#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAX_DEFAULT_JOBS = 4

// Estimated durations (seconds) for the known wall-clock-heavy Edge test files so
// greedy bin-packing puts them in distinct Deno processes instead of stacking them.
const KNOWN_HEAVY_WEIGHTS = new Map([
    ['supabase/functions/_shared/cdnGameFetch.test.ts', 12],
    ['supabase/functions/live-poll/checkpoint.test.ts', 11],
    ['supabase/functions/live-poll/runner.test.ts', 7],
    ['supabase/functions/refresh-views/scheduled.test.ts', 7],
    ['supabase/functions/sync-players/index.test.ts', 5],
    ['supabase/functions/sync-schedule/index.test.ts', 4],
    ['supabase/functions/lineup-optimizer/worker.test.ts', 4],
])

const toPosix = (filePath) => filePath.split(path.sep).join('/').replace(/^\.\//, '')

const parsePositiveInt = (raw) => {
    if (raw === undefined || raw === null || !/^[1-9]\d*$/.test(String(raw))) return null
    return Number(raw)
}

export function listEdgeTestFiles(root = ROOT) {
    const functionsDir = path.join(root, 'supabase/functions')
    const out = []
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) walk(full)
            else if (entry.name.endsWith('.test.ts')) out.push(toPosix(path.relative(root, full)))
        }
    }
    walk(functionsDir)
    return out.sort()
}

export function defaultEdgeJobs(env = process.env, cpus = availableParallelism()) {
    const explicit = parsePositiveInt(env.PANCAKE_EDGE_JOBS)
    if (explicit !== null) return explicit
    return Math.min(MAX_DEFAULT_JOBS, Math.max(1, cpus))
}

export function packEdgeTestBatches(files, workerCount) {
    const normalized = [...new Set(files.map(toPosix).filter(Boolean))].sort()
    const count = Math.min(Math.max(1, workerCount), Math.max(1, normalized.length))
    if (normalized.length === 0) return []
    if (count === 1) return [normalized]

    const weighted = normalized
        .map((file) => ({ file, weight: KNOWN_HEAVY_WEIGHTS.get(file) ?? 0.5 }))
        .sort((left, right) => right.weight - left.weight || left.file.localeCompare(right.file))

    const buckets = Array.from({ length: count }, () => ({ load: 0, files: [] }))
    for (const item of weighted) {
        buckets.sort((left, right) => left.load - right.load || left.files.length - right.files.length)
        buckets[0].files.push(item.file)
        buckets[0].load += item.weight
    }
    return buckets.map((bucket) => bucket.files.sort()).filter((bucket) => bucket.length > 0)
}

const spawnDenoBatch = (args, { cwd, env, inherit }) =>
    new Promise((resolve) => {
        if (inherit) {
            const child = spawn('deno', args, { cwd, env, stdio: 'inherit' })
            child.on('error', (error) => resolve({ status: 1, output: `${error.message}\n` }))
            child.on('close', (code) => resolve({ status: code ?? 1, output: '' }))
            return
        }
        const chunks = []
        const child = spawn('deno', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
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

// Run Edge test files across separate Deno processes rather than `deno test --parallel`,
// because Edge tests mutate Deno.env and globalThis.fetch and need process-level isolation.
export async function runDenoTestBatches(
    files,
    baseArgs,
    {
        cwd = ROOT,
        env = process.env,
        jobs = defaultEdgeJobs(env),
        run = spawnDenoBatch,
        writeOutput = (text) => { process.stdout.write(text) },
    } = {},
) {
    const batches = packEdgeTestBatches(files, jobs)
    if (batches.length === 0) return 0
    if (batches.length === 1) {
        const result = await run([...baseArgs, ...batches[0]], { cwd, env, inherit: true })
        if (result.output) writeOutput(result.output)
        return result.status
    }

    const results = await Promise.all(
        batches.map((batch) => run([...baseArgs, ...batch], { cwd, env, inherit: false })),
    )
    let exitCode = 0
    for (const [index, result] of results.entries()) {
        if (result.output) {
            writeOutput(result.output.endsWith('\n') ? result.output : `${result.output}\n`)
        }
        if (result.status !== 0) {
            exitCode = result.status
            writeOutput(`FAIL edge worker ${index + 1}/${batches.length} (exit ${result.status})\n`)
        }
    }
    return exitCode
}

function parseCliArgs(argv) {
    let runtime = false
    let explicitJobs = null
    let files = null
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index]
        if (token === '--runtime') {
            runtime = true
        } else if (token.startsWith('--jobs=')) {
            explicitJobs = parsePositiveInt(token.slice(7))
            if (explicitJobs === null) throw new Error(`Invalid --jobs value: ${token}`)
        } else if (token === '--jobs' || token === '-j') {
            explicitJobs = parsePositiveInt(argv[index + 1])
            if (explicitJobs === null) throw new Error(`Invalid ${token} value`)
            index += 1
        } else if (token.startsWith('--files=')) {
            files = token.slice(8).split(',').map((item) => item.trim()).filter(Boolean)
        } else if (token === '--files') {
            files = (argv[index + 1] ?? '').split(',').map((item) => item.trim()).filter(Boolean)
            index += 1
        }
    }
    return { runtime, explicitJobs, files }
}

async function main() {
    const parsed = parseCliArgs(process.argv.slice(2))
    const envFiles = process.env.PANCAKE_EDGE_TEST_FILES
        ? process.env.PANCAKE_EDGE_TEST_FILES.split(',').map((item) => item.trim()).filter(Boolean)
        : null
    const selectedFiles = parsed.files ?? envFiles ?? listEdgeTestFiles(ROOT)
    const baseArgs = parsed.runtime
        ? ['test', '--v8-flags=--expose-gc', '--no-check', '--no-lock', '--node-modules-dir=none', '-A']
        : ['test', '--v8-flags=--expose-gc', '--allow-env', '--allow-net', '--allow-read']
    const jobs = parsed.explicitJobs ?? defaultEdgeJobs(process.env)
    process.exitCode = await runDenoTestBatches(selectedFiles, baseArgs, { cwd: ROOT, env: process.env, jobs })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await main()
}
