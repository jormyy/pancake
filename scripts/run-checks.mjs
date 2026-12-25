import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { pathToFileURL } from 'node:url'

const USAGE = 'Usage: node scripts/run-checks.mjs [--jobs=<n>] <step> [<step> ...] [-- <args>]'
const MAX_DEFAULT_JOBS = 4
const readScripts = () => JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts ?? {}

const parsePositiveInt = (raw) => {
    if (raw === undefined || raw === null || !/^[1-9]\d*$/.test(String(raw))) return null
    return Number(raw)
}

export const defaultCheckJobs = (env = process.env, cpus = availableParallelism()) => {
    const fromEnv = parsePositiveInt(env.PANCAKE_CHECK_JOBS)
    if (fromEnv !== null) return fromEnv
    return Math.min(MAX_DEFAULT_JOBS, Math.max(1, cpus))
}

export const parseRunChecksArgs = (argv, env = process.env, cpus = availableParallelism()) => {
    const separator = argv.indexOf('--')
    const head = separator < 0 ? argv : argv.slice(0, separator)
    const forwarded = separator < 0 ? [] : argv.slice(separator + 1)
    const steps = []
    let explicitJobs = null

    for (let index = 0; index < head.length; index += 1) {
        const token = head[index]
        if (token.startsWith('--jobs=')) {
            const parsed = parsePositiveInt(token.slice(7))
            if (parsed === null) return { error: USAGE }
            explicitJobs = parsed
            continue
        }
        if (token === '--jobs' || token === '-j') {
            const parsed = parsePositiveInt(head[index + 1])
            if (parsed === null) return { error: USAGE }
            explicitJobs = parsed
            index += 1
            continue
        }
        if (token.startsWith('-j=')) {
            const parsed = parsePositiveInt(token.slice(3))
            if (parsed === null) return { error: USAGE }
            explicitJobs = parsed
            continue
        }
        steps.push(token)
    }

    if (steps.length === 0) return { error: USAGE }
    return {
        steps,
        forwarded,
        jobs: explicitJobs ?? defaultCheckJobs(env, cpus),
    }
}

export const childEnvForConcurrency = (env, concurrency, cpus = availableParallelism()) => {
    if (concurrency <= 1) return env
    // Divide CPU budget across nested runners so parallel parent and child pools do not oversubscribe workers.
    const divided = Math.max(1, Math.floor(cpus / concurrency))
    const currentCheckJobs = parsePositiveInt(env.PANCAKE_CHECK_JOBS)
    const currentFormalJobs = parsePositiveInt(env.PANCAKE_FORMAL_JOBS)
    return {
        ...env,
        PANCAKE_CHECK_JOBS: String(currentCheckJobs ? Math.min(currentCheckJobs, divided) : divided),
        PANCAKE_FORMAL_JOBS: String(currentFormalJobs ? Math.min(currentFormalJobs, divided) : divided),
    }
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ step?: string; index?: number; concurrency: number; env: NodeJS.ProcessEnv }} context
 */
const spawnStep = (command, args, context) =>
    new Promise((resolve) => {
        const { concurrency, env } = context
        if (concurrency <= 1) {
            const child = spawn(command, args, { stdio: 'inherit', env })
            child.on('error', (error) => resolve({ status: 1, output: `${error.message}\n` }))
            child.on('close', (code) => resolve({ status: code ?? 1, output: '' }))
            return
        }

        const chunks = []
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env })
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

const normalizeResult = (result) =>
    typeof result === 'number' || result === null || result === undefined
        ? { status: result ?? 1, output: '' }
        : { status: result.status ?? 1, output: result.output ?? '' }

export const runChecks = async (
    argv,
    run = spawnStep,
    log = console.log,
    scripts = readScripts(),
    options = {},
) => {
    const env = options.env ?? process.env
    const cpus = options.cpus ?? availableParallelism()
    const writeOutput = options.writeOutput ?? ((text) => process.stdout.write(text))
    const parsed = parseRunChecksArgs(argv, env, cpus)
    if (parsed.error) {
        log(parsed.error)
        return 2
    }

    const { steps, forwarded, jobs } = parsed
    let failed = false
    const runnable = []

    steps.forEach((step, index) => {
        const command = scripts[step]
        if (typeof command !== 'string') {
            failed = true
            log(`FAIL ${step} (missing script)`)
            return
        }
        if (command.trim() === '') {
            failed = true
            log(`FAIL ${step} (empty script)`)
            return
        }
        const args = ['run', step]
        if (index === steps.length - 1 && forwarded.length > 0) args.push('--', ...forwarded)
        runnable.push({ step, index, args })
    })

    const concurrency = Math.min(jobs, Math.max(1, runnable.length))
    const stepEnv = childEnvForConcurrency(env, concurrency, cpus)

    if (concurrency <= 1) {
        for (const item of runnable) {
            log(`RUN npm ${item.args.join(' ')}`)
            const { status, output } = normalizeResult(
                await run('npm', item.args, { step: item.step, index: item.index, concurrency: 1, env: stepEnv }),
            )
            if (output) writeOutput(output)
            const passed = status === 0
            if (!passed) failed = true
            log(passed ? `PASS ${item.step}` : `FAIL ${item.step} (exit ${status})`)
        }
        return failed ? 1 : 0
    }

    let cursor = 0
    const workers = Array.from({ length: concurrency }, async () => {
        while (cursor < runnable.length) {
            const item = runnable[cursor]
            cursor += 1
            const { status, output } = normalizeResult(
                await run('npm', item.args, {
                    step: item.step,
                    index: item.index,
                    concurrency,
                    env: stepEnv,
                }),
            )
            const passed = status === 0
            if (!passed) failed = true
            log(`RUN npm ${item.args.join(' ')}`)
            if (output) writeOutput(output.endsWith('\n') ? output : `${output}\n`)
            log(passed ? `PASS ${item.step}` : `FAIL ${item.step} (exit ${status})`)
        }
    })
    await Promise.all(workers)
    return failed ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = await runChecks(process.argv.slice(2))
}
