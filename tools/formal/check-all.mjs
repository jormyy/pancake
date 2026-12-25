#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { availableParallelism, homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const MAX_DEFAULT_JOBS = 4
// Schedule the longest suites first so parallel execution finishes near the slowest suite's duration.
const SCHEDULE_PRIORITY = ['work-queue', 'mutation-queue']

const parsePositiveInt = (raw) => {
    if (raw === undefined || raw === null || !/^[1-9]\d*$/.test(String(raw))) return null
    return Number(raw)
}

export function discoverFormalChecks(dir = here) {
    return readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(path.join(dir, entry.name, 'check.mjs')))
        .map((entry) => entry.name)
        .sort()
}

export function parseFormalArgs(argv, env = process.env, cpus = availableParallelism()) {
    let suites = null
    let explicitJobs = null
    let install = false
    let replays = false
    const forwarded = []

    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index]
        if (token === '--install') {
            install = true
            continue
        }
        if (token === '--replays' || token === '--all') {
            replays = true
            continue
        }
        if (token.startsWith('--suites=')) {
            suites = token.slice(9)
            continue
        }
        if (token === '--suites') {
            if (index + 1 >= argv.length) throw new Error('Missing value for --suites.')
            suites = argv[index + 1]
            index += 1
            continue
        }
        if (token.startsWith('--jobs=')) {
            explicitJobs = parsePositiveInt(token.slice(7))
            if (explicitJobs === null) throw new Error(`Invalid --jobs value: ${token}`)
            continue
        }
        if (token === '--jobs' || token === '-j') {
            explicitJobs = parsePositiveInt(argv[index + 1])
            if (explicitJobs === null) throw new Error(`Invalid ${token} value: ${argv[index + 1] ?? ''}`)
            index += 1
            continue
        }
        forwarded.push(token)
    }

    const envJobs = parsePositiveInt(env.PANCAKE_FORMAL_JOBS)
    const defaultJobs = Math.min(MAX_DEFAULT_JOBS, Math.max(1, cpus))
    return {
        suites,
        install,
        replays,
        forwarded,
        jobs: explicitJobs ?? envJobs ?? defaultJobs,
    }
}

export function selectFormalChecks(available, suitesOption) {
    if (suitesOption === null || suitesOption === undefined) return available
    const trimmed = suitesOption.trim()
    if (!trimmed) throw new Error('Empty --suites list.')
    if (trimmed === 'all') return available
    const requested = [...new Set(trimmed.split(',').map((item) => item.trim()).filter(Boolean))]
    if (!requested.length) throw new Error('Empty --suites list.')
    const known = new Set(available)
    const unknown = requested.filter((name) => !known.has(name))
    if (unknown.length) {
        throw new Error(`Unknown formal suite(s): ${unknown.join(', ')} (available: ${available.join(', ')})`)
    }
    return available.filter((name) => requested.includes(name))
}

export function argsForSuite(name, { install, replays, forwarded }) {
    const args = []
    if (install) args.push('--install')
    if (replays && name === 'work-queue') args.push('--replays')
    args.push(...forwarded)
    return args
}

// Download each unique TLC jar once before fanning out parallel suites, so concurrent
// --install runs do not race on writing and hashing the same cached jar file.
async function preinstallTlcJars(dir, selected, env = process.env) {
    const jars = new Map()
    for (const name of selected) {
        const coveragePath = path.join(dir, name, 'coverage.json')
        if (!existsSync(coveragePath)) continue
        const coverage = JSON.parse(readFileSync(coveragePath, 'utf8'))
        const tlc = coverage.tlc
        if (!tlc?.version || !tlc?.url || !tlc?.sha256) continue
        const jar =
            env.TLA2TOOLS ??
            path.join(homedir(), '.cache/pancake-formal', `tla2tools-${tlc.version}`, 'tla2tools.jar')
        if (!jars.has(jar)) jars.set(jar, tlc)
    }

    for (const [jar, tlc] of jars) {
        if (existsSync(jar)) continue
        mkdirSync(path.dirname(jar), { recursive: true })
        const response = await fetch(tlc.url)
        if (!response.ok) throw new Error(`TLC download failed: ${response.status}`)
        const buffer = Buffer.from(await response.arrayBuffer())
        const digest = createHash('sha256').update(buffer).digest('hex')
        if (digest !== tlc.sha256) {
            throw new Error(`Downloaded TLC has sha256 ${digest}; expected TLC ${tlc.version} ${tlc.sha256}.`)
        }
        const temp = `${jar}.${process.pid}.${Date.now()}.tmp`
        writeFileSync(temp, buffer)
        renameSync(temp, jar)
    }
}

const spawnSuite = (scriptPath, args, { concurrency, env }) =>
    new Promise((resolve) => {
        if (concurrency <= 1) {
            const child = spawn(process.execPath, [scriptPath, ...args], { stdio: 'inherit', env })
            child.on('error', (error) => resolve({ status: 1, output: `${error.message}\n` }))
            child.on('close', (code) => resolve({ status: code ?? 1, output: '' }))
            return
        }

        const chunks = []
        const child = spawn(process.execPath, [scriptPath, ...args], {
            stdio: ['ignore', 'pipe', 'pipe'],
            env,
        })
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

export async function runFormalChecks(
    argv,
    {
        dir = here,
        env = process.env,
        cpus = availableParallelism(),
        run = spawnSuite,
        log = console.log,
        writeOutput = (text) => process.stdout.write(text),
        preinstall = preinstallTlcJars,
    } = {},
) {
    const available = discoverFormalChecks(dir)
    if (!available.length) {
        log(`No tools/formal/*/check.mjs found in ${dir}.`)
        return 1
    }

    const parsed = parseFormalArgs(argv, env, cpus)
    const selected = selectFormalChecks(available, parsed.suites)
    if (parsed.install) await preinstall(dir, selected, env)

    const concurrency = Math.min(parsed.jobs, Math.max(1, selected.length))
    // On small (<4 CPU) machines, keep work-queue to one JVM while other formal suites run alongside it.
    const suiteEnv =
        concurrency > 1 && cpus < 4 && !env.PANCAKE_WORK_QUEUE_JOBS
            ? { ...env, PANCAKE_WORK_QUEUE_JOBS: '1' }
            : env
    const scheduled = [...selected].sort((left, right) => {
        const leftRank = SCHEDULE_PRIORITY.indexOf(left)
        const rightRank = SCHEDULE_PRIORITY.indexOf(right)
        if (leftRank !== -1 || rightRank !== -1) {
            return (leftRank === -1 ? Infinity : leftRank) - (rightRank === -1 ? Infinity : rightRank)
        }
        return left.localeCompare(right)
    })

    const failed = []
    if (concurrency <= 1) {
        for (const name of selected) {
            log(`== ${name}`)
            const suiteArgs = argsForSuite(name, parsed)
            const result = await run(path.join(dir, name, 'check.mjs'), suiteArgs, {
                name,
                concurrency: 1,
                env: suiteEnv,
            })
            if (result.output) writeOutput(result.output)
            if ((result.status ?? 1) !== 0) failed.push(name)
        }
    } else {
        let cursor = 0
        const workers = Array.from({ length: concurrency }, async () => {
            while (cursor < scheduled.length) {
                const name = scheduled[cursor]
                cursor += 1
                const suiteArgs = argsForSuite(name, parsed)
                const result = await run(path.join(dir, name, 'check.mjs'), suiteArgs, {
                    name,
                    concurrency,
                    env: suiteEnv,
                })
                log(`== ${name}`)
                if (result.output) {
                    writeOutput(result.output.endsWith('\n') ? result.output : `${result.output}\n`)
                }
                if ((result.status ?? 1) !== 0) failed.push(name)
            }
        })
        await Promise.all(workers)
        failed.sort()
    }

    log(failed.length ? `FAIL ${failed.join(', ')}` : `ok ${selected.length} formal check(s)`)
    return failed.length ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        process.exitCode = await runFormalChecks(process.argv.slice(2))
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error))
        process.exitCode = 1
    }
}
