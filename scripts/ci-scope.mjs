#!/usr/bin/env node
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { changedSince, dependencyGraph, listFiles, resolveModuleFile, toPosix } from './ci-test-plan.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const isWithin = (relPath, prefix) => {
    const cleanPrefix = prefix.replace(/\/+$/, '')
    return relPath === cleanPrefix || relPath.startsWith(`${cleanPrefix}/`)
}

function edgeGeneratedSources(root) {
    const generator = path.join(root, 'scripts/generate-edge-shared.mjs')
    if (!existsSync(generator)) return []
    const source = readFileSync(generator, 'utf8')
    const files = new Set()
    for (const match of source.matchAll(/\bread\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        files.add(toPosix(match[1]))
    }
    return [...files].sort()
}

function discoverEdgeDependencies(root) {
    const prefixes = ['supabase/functions', 'supabase/shared-src']
    const files = new Set([
        'supabase/config.toml',
        'deno.lock',
        'deno.json',
        'deno.jsonc',
        'package.json',
        'package-lock.json',
        'scripts/check-edge-functions.mjs',
        'scripts/run-deno-tests.mjs',
        'scripts/db-local-guard.mjs',
        'scripts/generate-edge-shared.mjs',
    ])

    for (const sourceFile of edgeGeneratedSources(root)) files.add(sourceFile)

    return { prefixes: [...prefixes, ...files, ...dependencyGraph(root)(...listFiles(root, 'supabase/functions')).files] }
}

function mutationQueueDependencies(root) {
    const modelPath = path.join(root, 'tools/formal/mutation-queue/model.mjs')
    const entries = []
    if (existsSync(modelPath)) {
        const source = readFileSync(modelPath, 'utf8')
        for (const match of source.matchAll(/\bload\(\s*['"](@\/[^'"]+)['"]\s*\)/g)) {
            const resolved = resolveModuleFile(root, 'tools/formal/mutation-queue/model.mjs', match[1])
            if (resolved) entries.push(resolved)
        }
    }
    if (!entries.length) {
        entries.push('lib/cache/mutation-queue.ts', 'lib/session-cache-registry.ts')
    }
    return dependencyGraph(root)(...entries).files
}

export function discoverFormalSuites(root = ROOT) {
    const formalDir = path.join(root, 'tools/formal')
    if (!existsSync(formalDir)) return []
    const suites = readdirSync(formalDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(path.join(formalDir, entry.name, 'check.mjs')))
        .map((entry) => entry.name)
        .sort()

    return suites.map((name) => {
        const suiteDir = `tools/formal/${name}`
        const coveragePath = path.join(root, suiteDir, 'coverage.json')
        const coverage = existsSync(coveragePath) ? JSON.parse(readFileSync(coveragePath, 'utf8')) : null
        const prefixes = [suiteDir]
        const files = new Set()
        let alwaysRun = false

        if (name === 'work-queue') {
            for (const file of coverage?.files ?? []) files.add(toPosix(file))
        } else if (name === 'mutation-queue') {
            for (const file of mutationQueueDependencies(root)) files.add(file)
        } else if (name === 'lock-order') {
            if (coverage?.sources?.functions) prefixes.push(toPosix(coverage.sources.functions))
            if (coverage?.sources?.triggers) prefixes.push(toPosix(coverage.sources.triggers))
        } else if (name === 'waiver-run') {
            if (coverage?.source?.dir) prefixes.push(toPosix(coverage.source.dir))
        } else if (name === 'trade-roster-holds') {
            if (coverage?.migrations?.dir) prefixes.push(toPosix(coverage.migrations.dir))
            for (const file of coverage?.files ?? []) files.add(toPosix(file))
        } else {
            // Fail open for newly added formal suites until their dependency mapping is wired here.
            alwaysRun = true
        }

        const needsJava = alwaysRun ? true : Boolean(coverage?.tlc)
        return {
            name,
            suiteDir,
            prefixes: [...new Set(prefixes)].sort(),
            files: [...files].sort(),
            needsJava,
            alwaysRun,
        }
    })
}

const matchesTarget = (changedFiles, { prefixes = [], files = [] }) => {
    const fileSet = new Set(files)
    const matched = changedFiles.filter(
        (changed) => fileSet.has(changed) || prefixes.some((prefix) => isWithin(changed, prefix)),
    )
    return matched
}

const FULL_EDGE = { edgeMode: 'full', edgeFiles: [], edgeEntrypoints: [] }

// Only a change inside single functions narrows the Edge checks, to what imports the changed files.
// Shared code, configuration and anything nothing imports run them all.
function edgePlan(root, changed, env) {
    if (env.PANCAKE_CI_TEST_SELECTION === 'full') return FULL_EDGE
    if (!changed.every((file) => /^supabase\/functions\/[^_/][^/]*\//.test(file) && existsSync(path.join(root, file)))) return FULL_EDGE
    const trace = dependencyGraph(root)
    const all = listFiles(root, 'supabase/functions')
        .filter((file) => file.endsWith('.test.ts') || /^supabase\/functions\/[^/]+\/index\.ts$/.test(file))
        .map((file) => ({ file, ...trace(file) }))
    if (changed.some((file) => !all.some((entry) => entry.reaches(file)))) return FULL_EDGE
    const files = all.filter((entry) => entry.scans || changed.some(entry.reaches)).map((entry) => entry.file)
    const edgeFiles = files.filter((file) => file.endsWith('.test.ts'))
    if (!edgeFiles.length) return FULL_EDGE
    return { edgeMode: 'selected', edgeFiles, edgeEntrypoints: files.filter((file) => !file.endsWith('.test.ts')) }
}

export function computeCiScope({ event = 'pull_request', changedFiles = null, root = ROOT, env = process.env } = {}) {
    const formalSuites = discoverFormalSuites(root)
    const allSuiteNames = formalSuites.map((suite) => suite.name)
    const anyJava = formalSuites.some((suite) => suite.needsJava)

    if (event !== 'pull_request') {
        return {
            edge: true,
            ...FULL_EDGE,
            formal: allSuiteNames.length > 0,
            formalSuites: allSuiteNames,
            formalNeedsJava: anyJava,
            workQueueReplays: allSuiteNames.includes('work-queue'),
            reasons: [`event=${event}: full coverage`],
        }
    }

    if (!Array.isArray(changedFiles)) {
        return {
            edge: true,
            ...FULL_EDGE,
            formal: allSuiteNames.length > 0,
            formalSuites: allSuiteNames,
            formalNeedsJava: anyJava,
            workQueueReplays: allSuiteNames.includes('work-queue'),
            reasons: ['changed files unavailable: failing open to full coverage'],
        }
    }

    const normalized = [...new Set(changedFiles.map(toPosix).filter(Boolean))].sort()
    const globalTriggers = [
        '.github/workflows/ci.yml',
        'scripts/ci-scope.mjs',
        'scripts/ci-test-plan.mjs',
        'scripts/run-deno-tests.mjs',
        'scripts/fast-tool.mjs',
    ]
    const globalHits = normalized.filter((file) => globalTriggers.includes(file))
    if (globalHits.length > 0) {
        return {
            edge: true,
            ...FULL_EDGE,
            formal: allSuiteNames.length > 0,
            formalSuites: allSuiteNames,
            formalNeedsJava: anyJava,
            workQueueReplays: allSuiteNames.includes('work-queue'),
            reasons: [`CI definition changed (${globalHits.join(', ')}): full coverage`],
        }
    }

    const reasons = []
    const edgeDeps = discoverEdgeDependencies(root)
    const edgeHits = matchesTarget(normalized, edgeDeps)
    const edge = edgeHits.length > 0
    const scoped = edge ? edgePlan(root, edgeHits, env) : FULL_EDGE
    if (edge) reasons.push(`edge matched: ${edgeHits.slice(0, 5).join(', ')} (${scoped.edgeMode === 'full' ? 'all' : scoped.edgeFiles.length} test files)`)

    const formalRunnerHit = normalized.includes('tools/formal/check-all.mjs')
    const selectedSuites = []
    let workQueueReplays = false

    for (const suite of formalSuites) {
        if (formalRunnerHit) {
            selectedSuites.push(suite)
            continue
        }
        if (suite.alwaysRun) {
            selectedSuites.push(suite)
            reasons.push(`formal/${suite.name}: always-run (unmapped suite)`)
            continue
        }
        const hits = matchesTarget(normalized, suite)
        if (hits.length > 0) {
            selectedSuites.push(suite)
            reasons.push(`formal/${suite.name} matched: ${hits.slice(0, 5).join(', ')}`)
            if (
                suite.name === 'work-queue' &&
                hits.some((file) => isWithin(file, 'tools/formal/work-queue'))
            ) {
                workQueueReplays = true
            }
        }
    }

    if (formalRunnerHit) {
        workQueueReplays = allSuiteNames.includes('work-queue')
        reasons.push('tools/formal/check-all.mjs changed: all formal suites')
    }

    const selectedNames = selectedSuites.map((suite) => suite.name)
    return {
        edge,
        ...scoped,
        formal: selectedNames.length > 0,
        formalSuites: selectedNames,
        formalNeedsJava: selectedSuites.some((suite) => suite.needsJava),
        workQueueReplays,
        reasons: reasons.length ? reasons : ['no Edge or formal dependencies touched'],
    }
}

function parseCliArgs(argv) {
    const options = { event: 'pull_request', base: '', head: '', files: null, githubOutput: '', json: false }
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index]
        if (token === '--event') { options.event = argv[index + 1] ?? ''; index += 1 }
        else if (token === '--base') { options.base = argv[index + 1] ?? ''; index += 1 }
        else if (token === '--head') { options.head = argv[index + 1] ?? ''; index += 1 }
        else if (token === '--files') {
            options.files = (argv[index + 1] ?? '').split(',').map((item) => item.trim()).filter(Boolean)
            index += 1
        }
        else if (token === '--github-output') { options.githubOutput = argv[index + 1] ?? ''; index += 1 }
        else if (token === '--json') { options.json = true }
    }
    return options
}

function main() {
    const options = parseCliArgs(process.argv.slice(2))
    const changedFiles =
        options.event !== 'pull_request'
            ? null
            : options.files ?? changedSince(options.base, options.head)
    const scope = computeCiScope({ event: options.event, changedFiles, root: ROOT })

    if (options.githubOutput) {
        const lines = [
            `edge=${scope.edge}`,
            `edge_mode=${scope.edgeMode}`,
            `edge_files=${scope.edgeMode === 'selected' ? scope.edgeFiles.join(',') : ''}`,
            `edge_entrypoints=${scope.edgeMode === 'selected' ? scope.edgeEntrypoints.join(',') : ''}`,
            `formal=${scope.formal}`,
            `formal_suites=${scope.formalSuites.join(',')}`,
            `formal_needs_java=${scope.formalNeedsJava}`,
            `work_queue_replays=${scope.workQueueReplays}`,
        ]
        appendFileSync(options.githubOutput, `${lines.join('\n')}\n`)
    }

    if (options.json) {
        console.log(JSON.stringify(scope, null, 2))
    } else {
        console.log(
            `CI scope (${options.event}): edge=${scope.edge} formal=${scope.formal} suites=[${scope.formalSuites.join(',')}] java=${scope.formalNeedsJava} work_queue_replays=${scope.workQueueReplays}`,
        )
        for (const reason of scope.reasons) console.log(`  - ${reason}`)
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main()
}
