#!/usr/bin/env node
// Picks the Vitest and Node tests a pull request can affect. Whatever it cannot place runs everything:
// a changed file no test reaches, a deleted file, a shared test input, or a diff it cannot read.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runChecks } from './run-checks.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json']
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx|css)$/
const TEST_FILE = /\.test\.(?:tsx?|mjs)$/
// These open repository files by path; app code reaches them only through imports.
const TOOLING = /^(?:tests|core\/tests|scripts|tools|eslint|packages|assets)\//
const SHARED_INPUT = /^(?:\.github\/|tests\/helpers\/|core\/[^/]+$|scripts\/(?:ci-scope|ci-test-plan|run-checks|fast-tool)\.mjs$|[^/]+$)/
// These read whatever a folder, Git, a compiler or another program opens, so no list of paths says
// which change affects them.
const READS_ANYTHING = /\b(?:readdir|readDir|glob)(?:Sync)?\s*\(|\bimport\.meta\.glob\b|\bchild_process\b|\bDeno\.Command\b|\bnew ESLint\b|\bts\.createProgram\b|\breadConfigFile\b/

const SETUP_FILES = ['tests/helpers/vector-icons-mock.ts', 'tests/helpers/dom-setup.ts', 'vitest.config.ts']

export const toPosix = (filePath) => filePath.split(path.sep).join('/').replace(/^\.\//, '')
const isDocument = (file) => file.endsWith('.md')

const isFile = (file) => existsSync(file) && statSync(file).isFile()

export function listFiles(root, folder) {
    const absolute = path.join(root, folder)
    if (!existsSync(absolute)) return []
    return readdirSync(absolute, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => toPosix(path.relative(root, path.join(entry.parentPath, entry.name))))
        .filter((file) => !file.includes('node_modules/'))
        .sort()
}

function moduleBase(root, fromFile, specifier) {
    if (specifier.startsWith('@/')) return path.join(root, specifier.slice(2))
    return /^\.\.?\//.test(specifier) ? path.resolve(root, path.dirname(fromFile), specifier) : null
}

export function resolveModuleFile(root, fromFile, specifier) {
    const base = moduleBase(root, fromFile, specifier)
    if (!base) return null
    for (const target of new Set([base, base.replace(/\.[cm]?js$/, '')])) {
        const found = [target, ...EXTENSIONS.map((ext) => target + ext), ...EXTENSIONS.map((ext) => path.join(target, `index${ext}`))].find(isFile)
        const relative = found && toPosix(path.relative(root, found))
        if (relative && !relative.startsWith('..')) return relative
    }
    return null
}

function extractSpecifiers(source) {
    return [
        /\bfrom\s*['"]([^'"]+)['"]/g,
        /(?:^|[\n;])\s*import\s*['"]([^'"]+)['"]/g,
        /\b(?:import|require|require\.resolve|vi\.(?:mock|doMock|importActual))\s*(?:<[^()]*>)?\s*\(\s*['"]([^'"]+)['"]/g,
        /\bnew\s+URL\s*\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g,
    ].flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[1]))
}

// Any path in the text counts, comments and missing files included: a spare match only runs one more
// test, and a deleted file still belongs to the tests that name it.
function mentionedPaths(root, fromFile, source) {
    // Each run of literals in path.join(ROOT, 'public', name(file)). The rest is only known at run time,
    // so the folder it starts in counts.
    const joined = [...source.matchAll(/\b(?:join|resolve)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g)]
        .flatMap((match) => match[1].match(/(['"`])[^'"`$]*\1(?:\s*,\s*(['"`])[^'"`$]*\2)*/g) ?? [])
        .map((run) => [...run.matchAll(/['"`]([^'"`]*)['"`]/g)].map((part) => part[1]).join('/'))
    const computed = [...source.matchAll(/`([\w@.()/-]+)\$\{/g)].map((match) => match[1].replace(/\/[^/]*$/, ''))
    const written = [...source.matchAll(/(?:\.{1,2}\/)*[\w@.()[\]-]+(?:\/[\w@.()[\]-]+)+/g)].map((match) => match[0])
    const found = new Set()
    for (const mention of new Set([...joined, ...computed, ...written].filter(Boolean))) {
        for (const candidate of [path.join(root, mention), path.resolve(root, path.dirname(fromFile), mention)]) {
            const relative = toPosix(path.relative(root, candidate))
            if (relative && !relative.startsWith('..')) found.add(relative)
        }
        const module = resolveModuleFile(root, fromFile, mention)
        if (module) found.add(module)
    }
    return found
}

export function dependencyGraph(root) {
    const direct = new Map()
    const read = (file) => {
        if (direct.has(file)) return direct.get(file)
        const entry = { files: new Set(), scans: false }
        direct.set(file, entry)
        const absolute = path.join(root, file)
        if (!SOURCE.test(file) || !isFile(absolute)) return entry
        const source = readFileSync(absolute, 'utf8')
        for (const specifier of extractSpecifiers(source)) {
            const resolved = resolveModuleFile(root, file, specifier)
            if (resolved) entry.files.add(resolved)
            else {
                // An import of a deleted file still depends on it, under any name it may have had.
                const missing = moduleBase(root, file, specifier)
                if (missing) for (const ext of ['', ...EXTENSIONS]) entry.files.add(toPosix(path.relative(root, missing + ext)))
            }
        }
        // Its types come from core/src and what runs comes from core/cjs.
        if (source.includes('@pancake/core')) entry.files.add('core/src/index.ts').add('core/cjs/index.js')
        if (TOOLING.test(file) || TEST_FILE.test(file)) {
            entry.scans = READS_ANYTHING.test(source)
            for (const mention of mentionedPaths(root, file, source)) entry.files.add(mention)
        }
        return entry
    }
    return (...entries) => {
        const files = new Set(entries)
        let scans = false
        for (const file of files) {
            const entry = read(file)
            scans ||= entry.scans
            for (const next of entry.files) files.add(next)
        }
        return { files, scans, reaches: (file) => files.has(file) || [...parents(file)].some((folder) => files.has(folder)) }
    }
}

// A test that names a folder depends on everything inside it.
function* parents(file) {
    for (let folder = path.posix.dirname(file); folder !== '.'; folder = path.posix.dirname(folder)) yield folder
}

export function computeTestPlan({ event = 'pull_request', changedFiles = null, root = ROOT, env = process.env } = {}) {
    const inventory = {
        vitest: ['tests', 'core/tests'].flatMap((folder) => listFiles(root, folder)).filter((file) => /\.test\.tsx?$/.test(file)),
        node: ['scripts', 'tests', 'tools'].flatMap((folder) => listFiles(root, folder)).filter((file) => file.endsWith('.test.mjs')),
    }
    const plan = (mode, keep, reasons) => ({
        mode,
        vitestFiles: inventory.vitest.filter(keep),
        nodeFiles: inventory.node.filter(keep),
        inventoryCounts: { vitest: inventory.vitest.length, node: inventory.node.length },
        reasons,
    })
    const full = (reason) => plan('full', () => true, [reason])

    if (env.PANCAKE_CI_TEST_SELECTION === 'full') return full('PANCAKE_CI_TEST_SELECTION=full')
    if (event !== 'pull_request' && event !== 'local') return full(`${event} runs everything`)
    if (!changedFiles?.length) return full('no readable diff')

    const trace = dependencyGraph(root)
    const snapshotOf = (file) => path.posix.join(path.posix.dirname(file), '__snapshots__', `${path.posix.basename(file)}.snap`)
    const tests = [...inventory.vitest, ...inventory.node].map((file) => ({ file, ...trace(file, snapshotOf(file)) }))
    const setup = trace(...SETUP_FILES)
    const selected = new Set(tests.filter((test) => test.scans).map((test) => test.file))
    const reasons = [`${selected.size} tests that scan folders or Git always run`]

    for (const file of new Set(changedFiles.map(toPosix))) {
        if (isDocument(file) || TEST_FILE.test(file)) {
            // The scanning tests cover a deleted test and a document no test names.
        } else if (SHARED_INPUT.test(file) || setup.reaches(file)) return full(`shared test input: ${file}`)
        else if (!isFile(path.join(root, file))) return full(`deleted file: ${file}`)
        const owners = tests.filter((test) => test.reaches(file))
        if (!owners.length && !isDocument(file) && isFile(path.join(root, file))) return full(`no test reaches ${file}`)
        for (const owner of owners) selected.add(owner.file)
        reasons.push(`${file}: ${owners.length} tests`)
    }
    return plan('selected', (file) => selected.has(file), reasons)
}

const git = (root, ...args) => {
    const result = spawnSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    return result.status === 0 ? result.stdout : null
}

// Without rename detection a moved file shows as a deletion too, so its old importers count.
export function changedSince(base, head, root = ROOT) {
    if (!base || !head) return null
    return git(root, 'diff', '--name-only', '--no-renames', '-z', `${base}...${head}`)?.split('\0').filter(Boolean) ?? null
}

function changedLocally(root = ROOT) {
    const mergeBase = git(root, 'merge-base', 'origin/main', 'HEAD')?.trim()
    const tracked = mergeBase && git(root, 'diff', '--name-only', '--no-renames', '-z', mergeBase)
    const untracked = git(root, 'ls-files', '--others', '--exclude-standard', '-z')
    if (typeof tracked !== 'string' || untracked === null) return null
    return [...tracked.split('\0'), ...untracked.split('\0')].filter(Boolean)
}

async function main(argv) {
    const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : '') ?? ''
    const local = argv.includes('--local')
    const changedFiles = argv.includes('--files') ? option('--files').split(',').filter(Boolean)
        : local ? changedLocally() : changedSince(option('--base'), option('--head'))
    if (local && changedFiles?.length === 0) return console.log('No changed files.')

    const plan = computeTestPlan({ event: local ? 'local' : 'pull_request', changedFiles })
    console.log(`Test plan (${plan.mode}): Vitest ${plan.vitestFiles.length}/${plan.inventoryCounts.vitest}, Node ${plan.nodeFiles.length}/${plan.inventoryCounts.node}, Python 1/1`)
    for (const reason of plan.reasons) console.log(`  ${reason}`)
    if (!argv.includes('--run')) return
    if (plan.mode === 'full') {
        process.exitCode = await runChecks(['test:vitest', 'test:python', 'test:node'])
        return
    }
    const run = (command, args) => {
        const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit' })
        if (result.error) console.error(result.error.message)
        if (result.status !== 0) process.exitCode = 1
    }
    if (plan.vitestFiles.length) run('node_modules/.bin/vitest', ['run', ...plan.vitestFiles])
    if (plan.nodeFiles.length) run(process.execPath, ['--test', ...plan.nodeFiles])
    run('npm', ['run', 'test:python'])
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
