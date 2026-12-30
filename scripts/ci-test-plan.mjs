#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runChecks } from './run-checks.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json']
const CODE_EXTENSION_PATTERN = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/

const toPosix = (filePath) => filePath.split(path.sep).join('/').replace(/^\.\//, '')
const isWithin = (relPath, prefix) => {
    const cleanPrefix = prefix.replace(/\/+$/, '')
    return relPath === cleanPrefix || relPath.startsWith(`${cleanPrefix}/`)
}

// Inputs whose change can affect any test across the repository; editing any of these
// forces the full suite (fail-open) rather than a narrowed PR selection.
export const GLOBAL_FULL_SUITE_FILES = new Set([
    'package.json',
    'package-lock.json',
    'core/package.json',
    'vitest.config.ts',
    'vite.config.mts',
    'knip.json',
    'eslint.config.js',
    'eslint-suppressions.json',
    'tsconfig.json',
    'tsconfig.tests.json',
    'tsconfig.e2e.json',
    'tsconfig.harness-boundaries.json',
    'tsconfig.live.json',
    'core/tsconfig.json',
    '.github/workflows/ci.yml',
    'scripts/ci-scope.mjs',
    'scripts/ci-test-plan.mjs',
    'scripts/run-checks.mjs',
    'scripts/fast-tool.mjs',
])

export const GLOBAL_FULL_SUITE_PREFIXES = [
    'tests/helpers',
]

// Edge inputs that require the full 141-file Edge suite rather than per-function scoping.
export const EDGE_FULL_SUITE_FILES = new Set([
    'supabase/config.toml',
    'deno.lock',
    'deno.json',
    'deno.jsonc',
    'package.json',
    'package-lock.json',
    'types/database.ts',
    'scripts/check-edge-functions.mjs',
    'scripts/run-deno-tests.mjs',
    'scripts/db-local-guard.mjs',
    'scripts/generate-edge-shared.mjs',
    '.github/workflows/ci.yml',
    'scripts/ci-scope.mjs',
    'scripts/ci-test-plan.mjs',
])

export const EDGE_FULL_SUITE_PREFIXES = [
    'supabase/functions/_shared',
    'supabase/shared-src',
    'core/src',
]

// Fast invariant tests kept on every PR selection regardless of diff.
const FIXED_VITEST_SMOKE = [
    'tests/security-regression.test.ts',
]

const FIXED_NODE_SMOKE = [
    'scripts/ci-scope.test.mjs',
    'scripts/ci-test-plan.test.mjs',
]

// Explicit owners for non-import boundaries (migrations, canonical SQL, ESLint rules, docs, design tokens).
const EXPLICIT_OWNER_RULES = [
    {
        reason: 'explicit-owner:migrations',
        match: (file) => isWithin(file, 'supabase/migrations'),
        vitest: [
            'tests/release-history-attestations.test.ts',
            'tests/release-edge-compatibility.test.ts',
            'tests/migration-deployment-safety.test.ts',
            'tests/e2e-attestation-head.test.ts',
            'tests/rls-grants.test.ts',
            'tests/db-security-catalog-contract.test.ts',
            'tests/db-source-rules.test.ts',
            'tests/db-function-source-parity.test.ts',
            'tests/realtime-publication.test.ts',
            'tests/security-regression.test.ts',
            'tests/database-types-parity.test.ts',
        ],
        node: [],
    },
    {
        reason: 'explicit-owner:sql-sources',
        match: (file) => isWithin(file, 'supabase/sql'),
        vitest: [
            'tests/db-source-rules.test.ts',
            'tests/db-function-source-parity.test.ts',
            'tests/release-edge-compatibility.test.ts',
            'tests/rls-grants.test.ts',
            'tests/db-security-catalog-contract.test.ts',
        ],
        node: [],
    },
    {
        reason: 'explicit-owner:release-notes',
        match: (file) => file === 'supabase/RELEASE-DB.md' || isWithin(file, 'scripts/release'),
        vitest: [
            'tests/release-edge-compatibility.test.ts',
            'tests/e2e-release-contracts.test.ts',
            'tests/release-script.test.ts',
        ],
        node: [],
    },
    {
        reason: 'explicit-owner:database-types',
        match: (file) => file === 'types/database.ts' || file === 'scripts/generate-database-types.mjs',
        vitest: [
            'tests/database-types-parity.test.ts',
            'tests/e2e-database-type-generator.test.ts',
        ],
        node: [],
    },
    {
        reason: 'explicit-owner:design-tokens',
        match: (file) =>
            file === 'constants/tokens.ts'
            || file === 'constants/boot-shell.ts'
            || file === 'scripts/check-design-system.mjs',
        vitest: [
            'tests/ui/design-system.test.ts',
        ],
        node: [],
    },
    {
        reason: 'explicit-owner:eslint-rules',
        match: (file) => isWithin(file, 'eslint'),
        vitestPrefix: ['tests/guards', 'tests/lint', 'tests/eslint'],
        vitestPattern: /(?:eslint|lint|source-text|eastern-day|game-phase|lifecycle-owner|paged-reads|pick-years|roster-capacity|runtime-boundaries|scoped-resource|game-lock)/,
        node: [],
    },
    {
        reason: 'explicit-owner:docs',
        match: (file) => isWithin(file, 'docs') || file === 'AGENTS.md' || file === 'README.md',
        vitest: [
            'tests/e2e-release-contracts.test.ts',
            'tests/release-edge-compatibility.test.ts',
        ],
        node: [],
    },
    {
        reason: 'explicit-owner:formal',
        match: (file) => isWithin(file, 'tools/formal'),
        vitestPrefix: ['tests/guards'],
        nodePrefix: ['tools/formal'],
    },
    {
        reason: 'explicit-owner:assets-fonts',
        match: (file) => isWithin(file, 'assets/fonts'),
        vitestPattern: /(?:icon|font|document|web)/i,
        node: [],
    },
]

const DOC_OR_MEDIA_ONLY = (file) =>
    /\.(?:md|txt|png|jpe?g|webp|svg|ico|woff2?)$/i.test(file)
    || isWithin(file, '.claude')

function walkFiles(dir, out = []) {
    if (!existsSync(dir)) return out
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walkFiles(full, out)
        else out.push(full)
    }
    return out
}

export function discoverTestInventory(root = ROOT) {
    const vitest = []
    for (const base of ['tests', 'core/tests']) {
        for (const full of walkFiles(path.join(root, base))) {
            const rel = toPosix(path.relative(root, full))
            if (/\.(?:test)\.(?:ts|tsx)$/.test(rel)) vitest.push(rel)
        }
    }

    const nodeSet = new Set()
    for (const base of ['scripts', 'tools', 'tests']) {
        for (const full of walkFiles(path.join(root, base))) {
            const rel = toPosix(path.relative(root, full))
            if (rel.endsWith('.test.mjs')) nodeSet.add(rel)
        }
    }

    const edge = []
    for (const full of walkFiles(path.join(root, 'supabase/functions'))) {
        const rel = toPosix(path.relative(root, full))
        if (rel.endsWith('.test.ts')) edge.push(rel)
    }

    return {
        vitest: [...new Set(vitest)].sort(),
        node: [...nodeSet].sort(),
        edge: [...new Set(edge)].sort(),
    }
}

function resolveModuleFile(root, fromFile, specifier) {
    let base
    if (specifier.startsWith('@/')) {
        base = path.join(root, specifier.slice(2))
    } else if (specifier === '@pancake/core') {
        base = path.join(root, 'core/src/index')
    } else if (specifier.startsWith('@pancake/core/')) {
        base = path.join(root, 'core/src', specifier.slice('@pancake/core/'.length))
    } else if (specifier.startsWith('./') || specifier.startsWith('../')) {
        base = path.resolve(path.dirname(fromFile), specifier)
    } else {
        return null
    }

    const stripped = base.replace(/\.(?:js|mjs|cjs)$/, '')
    const bases = stripped !== base ? [base, stripped] : [base]
    for (const target of bases) {
        const candidates = [
            target,
            ...SCRIPT_EXTENSIONS.map((ext) => `${target}${ext}`),
            ...SCRIPT_EXTENSIONS.map((ext) => path.join(target, `index${ext}`)),
        ]
        for (const candidate of candidates) {
            if (!existsSync(candidate)) continue
            try {
                if (!statSync(candidate).isFile()) continue
            } catch {
                continue
            }
            const rel = toPosix(path.relative(root, candidate))
            if (!rel.startsWith('..')) return { abs: candidate, rel }
        }
    }
    return null
}

function extractSpecifiers(source) {
    const specifiers = []
    const patterns = [
        /\bfrom\s+['"]([^'"]+)['"]/g,
        /(?:^|[\n;])\s*import\s+['"]([^'"]+)['"]/g,
        /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
        /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
        /\bvi\.(?:mock|doMock|importActual)\s*\(\s*['"]([^'"]+)['"]/g,
        /\bnew\s+URL\s*\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g,
    ]
    for (const pattern of patterns) {
        for (const match of source.matchAll(pattern)) specifiers.push(match[1])
    }
    return specifiers
}

// Capture explicit repo-relative file path literals read from disk by tests
// (e.g., readFileSync('supabase/RELEASE-DB.md'), 'scripts/generate-database-types.mjs', 'tests/fixtures/...').
const REPO_ROOT_SEGMENTS = '(?:app|assets|components|constants|contexts|core|docs|eslint|hooks|lib|public|scripts|server|supabase|tests|tools|types|web|api)'
const REPO_PATH_LITERAL = new RegExp(`['"\`](${REPO_ROOT_SEGMENTS}/[A-Za-z0-9._/@\\-]+\\.[A-Za-z0-9]+)['"\`]`, 'g')

function extractRepoPathLiterals(root, source) {
    const found = []
    for (const match of source.matchAll(REPO_PATH_LITERAL)) {
        const candidate = toPosix(match[1])
        const full = path.join(root, candidate)
        if (existsSync(full)) found.push(candidate)
    }
    return found
}

function buildReverseIndex(root, testFiles) {
    // Map each dependency file -> Set of test files that transitively import or reference it.
    const reverse = new Map()
    const directDepsCache = new Map()

    const getDirectDeps = (rel) => {
        if (directDepsCache.has(rel)) return directDepsCache.get(rel)
        const abs = path.join(root, rel)
        if (!existsSync(abs) || !CODE_EXTENSION_PATTERN.test(rel)) {
            directDepsCache.set(rel, [])
            return []
        }
        const source = readFileSync(abs, 'utf8')
        const deps = new Set()
        for (const spec of extractSpecifiers(source)) {
            const resolved = resolveModuleFile(root, abs, spec)
            if (resolved) deps.add(resolved.rel)
        }
        for (const literal of extractRepoPathLiterals(root, source)) {
            deps.add(literal)
        }
        const list = [...deps]
        directDepsCache.set(rel, list)
        return list
    }

    for (const testFile of testFiles) {
        const visited = new Set([testFile])
        const queue = [testFile]
        while (queue.length > 0) {
            const current = queue.shift()
            for (const dep of getDirectDeps(current)) {
                let owners = reverse.get(dep)
                if (!owners) {
                    owners = new Set()
                    reverse.set(dep, owners)
                }
                owners.add(testFile)
                if (!visited.has(dep)) {
                    visited.add(dep)
                    queue.push(dep)
                }
            }
        }
    }

    return reverse
}

function diffChangedFiles(base, head, root = ROOT) {
    if (!base || !head) return null
    const baseOk = spawnSync('git', ['cat-file', '-e', `${base}^{commit}`], { cwd: root }).status === 0
    const headOk = spawnSync('git', ['cat-file', '-e', `${head}^{commit}`], { cwd: root }).status === 0
    if (!baseOk || !headOk) return null
    const result = spawnSync('git', ['diff', '--name-status', `${base}...${head}`], {
        cwd: root,
        encoding: 'utf8',
    })
    if (result.status !== 0) return null
    const changed = new Set()
    for (const line of result.stdout.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const parts = trimmed.split('\t')
        // Include both old and new paths on renames/copies so callers of removed paths stay covered.
        for (const rel of parts.slice(1)) {
            if (rel) changed.add(toPosix(rel))
        }
    }
    return [...changed].sort()
}

function localChangedFiles(root = ROOT) {
    const changed = new Set()
    const baseCheck = spawnSync('git', ['rev-parse', '--verify', 'origin/main'], { cwd: root })
    if (baseCheck.status === 0) {
        const diff = diffChangedFiles('origin/main', 'HEAD', root)
        if (diff) diff.forEach((file) => changed.add(file))
    }
    const status = spawnSync('git', ['status', '--porcelain=v1', '-uall'], { cwd: root, encoding: 'utf8' })
    if (status.status === 0) {
        for (const line of status.stdout.split('\n')) {
            if (line.length < 4) continue
            const entry = line.slice(3).trim()
            if (entry.includes(' -> ')) {
                for (const part of entry.split(' -> ')) changed.add(toPosix(part.trim()))
            } else if (entry) {
                changed.add(toPosix(entry))
            }
        }
    }
    return [...changed].sort()
}

function edgeFunctionName(rel) {
    const match = rel.match(/^supabase\/functions\/([^/]+)\//)
    if (!match || match[1].startsWith('_')) return null
    return match[1]
}

export function computeTestPlan({
    event = 'pull_request',
    changedFiles = null,
    root = ROOT,
    env = process.env,
} = {}) {
    const inventory = discoverTestInventory(root)
    const vitestSet = new Set(inventory.vitest)
    const nodeSet = new Set(inventory.node)
    const edgeSet = new Set(inventory.edge)

    const fullPlan = (reason) => ({
        mode: 'full',
        vitestMode: 'full',
        nodeMode: 'full',
        edgeMode: 'full',
        vitestFiles: inventory.vitest,
        nodeFiles: inventory.node,
        edgeFiles: inventory.edge,
        edgeEntrypoints: null,
        inventoryCounts: {
            vitest: inventory.vitest.length,
            node: inventory.node.length,
            edge: inventory.edge.length,
        },
        reasons: [reason],
    })

    if (env.PANCAKE_CI_TEST_SELECTION === 'full') {
        return fullPlan('fail-open:PANCAKE_CI_TEST_SELECTION=full')
    }
    if (event !== 'pull_request' && event !== 'local') {
        return fullPlan(`event=${event}:full-coverage`)
    }
    if (!Array.isArray(changedFiles)) {
        return fullPlan('fail-open:changed-files-unavailable')
    }

    const normalized = [...new Set(changedFiles.map(toPosix).filter(Boolean))].sort()
    if (normalized.length === 0) {
        return {
            mode: 'selected',
            vitestMode: 'selected',
            nodeMode: 'selected',
            edgeMode: 'selected',
            vitestFiles: FIXED_VITEST_SMOKE.filter((file) => vitestSet.has(file)),
            nodeFiles: FIXED_NODE_SMOKE.filter((file) => nodeSet.has(file)),
            edgeFiles: [],
            edgeEntrypoints: [],
            inventoryCounts: {
                vitest: inventory.vitest.length,
                node: inventory.node.length,
                edge: inventory.edge.length,
            },
            reasons: ['no-changed-files:fixed-smoke-only'],
        }
    }

    const globalHits = normalized.filter(
        (file) =>
            GLOBAL_FULL_SUITE_FILES.has(file)
            || GLOBAL_FULL_SUITE_PREFIXES.some((prefix) => isWithin(file, prefix))
            || (!file.includes('/') && !DOC_OR_MEDIA_ONLY(file)),
    )
    if (globalHits.length > 0) {
        return fullPlan(`fail-open:global-trigger(${globalHits.slice(0, 5).join(', ')})`)
    }

    const selectedVitest = new Set()
    const selectedNode = new Set()
    const selectedEdge = new Set()
    const reasons = []

    const addVitest = (file, why) => {
        if (!vitestSet.has(file)) return
        if (!selectedVitest.has(file)) {
            selectedVitest.add(file)
            if (reasons.length < 40) reasons.push(`${why}:${file}`)
        }
    }
    const addNode = (file, why) => {
        if (!nodeSet.has(file)) return
        if (!selectedNode.has(file)) {
            selectedNode.add(file)
            if (reasons.length < 40) reasons.push(`${why}:${file}`)
        }
    }
    const addEdge = (file, why) => {
        if (!edgeSet.has(file)) return
        if (!selectedEdge.has(file)) {
            selectedEdge.add(file)
            if (reasons.length < 40) reasons.push(`${why}:${file}`)
        }
    }

    for (const file of FIXED_VITEST_SMOKE) addVitest(file, 'fixed-smoke')
    for (const file of FIXED_NODE_SMOKE) addNode(file, 'fixed-smoke')

    const reverseVitest = buildReverseIndex(root, inventory.vitest)
    const reverseNode = buildReverseIndex(root, inventory.node)
    const reverseEdge = buildReverseIndex(root, inventory.edge)

    let edgeFullReason = null
    const touchedEdgeFunctions = new Set()
    let failOpenMainReason = null

    for (const file of normalized) {
        let matchedAny = false

        // 1. Changed test files always run themselves.
        if (vitestSet.has(file)) { addVitest(file, 'changed-test'); matchedAny = true }
        if (nodeSet.has(file)) { addNode(file, 'changed-test'); matchedAny = true }
        if (edgeSet.has(file)) { addEdge(file, 'changed-test'); matchedAny = true }

        // 2. Transitive reverse imports & explicit repo-path references.
        for (const testFile of reverseVitest.get(file) ?? []) {
            addVitest(testFile, `reverse-dep(${file})`)
            matchedAny = true
        }
        for (const testFile of reverseNode.get(file) ?? []) {
            addNode(testFile, `reverse-dep(${file})`)
            matchedAny = true
        }
        for (const testFile of reverseEdge.get(file) ?? []) {
            addEdge(testFile, `reverse-dep(${file})`)
            matchedAny = true
        }

        // 3. Explicit non-import boundary owners.
        for (const rule of EXPLICIT_OWNER_RULES) {
            if (!rule.match(file)) continue
            matchedAny = true
            for (const candidate of rule.vitest ?? []) addVitest(candidate, rule.reason)
            for (const candidate of rule.node ?? []) addNode(candidate, rule.reason)
            for (const prefix of rule.vitestPrefix ?? []) {
                for (const candidate of inventory.vitest) {
                    if (isWithin(candidate, prefix)) addVitest(candidate, rule.reason)
                }
            }
            for (const prefix of rule.nodePrefix ?? []) {
                for (const candidate of inventory.node) {
                    if (isWithin(candidate, prefix)) addNode(candidate, rule.reason)
                }
            }
            if (rule.vitestPattern) {
                for (const candidate of inventory.vitest) {
                    if (rule.vitestPattern.test(candidate)) addVitest(candidate, rule.reason)
                }
            }
        }

        // 4. Edge function scoping.
        if (
            EDGE_FULL_SUITE_FILES.has(file)
            || EDGE_FULL_SUITE_PREFIXES.some((prefix) => isWithin(file, prefix))
        ) {
            edgeFullReason ??= `edge-full(${file})`
        } else {
            const fnName = edgeFunctionName(file)
            if (fnName) {
                touchedEdgeFunctions.add(fnName)
                const prefix = `supabase/functions/${fnName}`
                for (const candidate of inventory.edge) {
                    if (isWithin(candidate, prefix)) {
                        addEdge(candidate, `edge-function(${fnName})`)
                        matchedAny = true
                    }
                }
            }
        }

        // 5. Same-directory fallback for deleted or newly added non-doc files with no reverse imports yet.
        if (!matchedAny && !DOC_OR_MEDIA_ONLY(file)) {
            const dir = path.posix.dirname(file)
            const stem = path.posix.basename(file, path.posix.extname(file))
            let siblingMatched = false
            for (const candidate of inventory.vitest) {
                if (candidate.includes(`/${stem}.`) || path.posix.dirname(candidate) === dir) {
                    addVitest(candidate, `sibling-fallback(${file})`)
                    siblingMatched = true
                }
            }
            for (const candidate of inventory.node) {
                if (candidate.includes(`/${stem}.`) || path.posix.dirname(candidate) === dir) {
                    addNode(candidate, `sibling-fallback(${file})`)
                    siblingMatched = true
                }
            }
            // If an edited code file outside known doc/UI/test directories still has no owner, fail open.
            const isKnownAppOrScriptTree =
                isWithin(file, 'app')
                || isWithin(file, 'components')
                || isWithin(file, 'hooks')
                || isWithin(file, 'contexts')
                || isWithin(file, 'web')
                || isWithin(file, 'tests')
                || isWithin(file, 'supabase/functions')
                || isWithin(file, 'supabase/tests')
                || isWithin(file, 'scripts')
                || isWithin(file, 'tools')
            if (!siblingMatched && !isKnownAppOrScriptTree) {
                failOpenMainReason ??= `fail-open:unmapped-file(${file})`
            }
        }
    }

    if (failOpenMainReason) {
        return fullPlan(failOpenMainReason)
    }

    const vitestFiles = [...selectedVitest].sort()
    const nodeFiles = [...selectedNode].sort()
    const edgeMode = edgeFullReason || selectedEdge.size === 0 ? 'full' : 'selected'
    const edgeFiles = edgeMode === 'full' ? inventory.edge : [...selectedEdge].sort()
    const edgeEntrypoints = edgeMode === 'full'
        ? null
        : [...touchedEdgeFunctions]
            .map((name) => `supabase/functions/${name}/index.ts`)
            .filter((rel) => existsSync(path.join(root, rel)))
            .sort()

    if (edgeFullReason) reasons.push(edgeFullReason)

    return {
        mode: 'selected',
        vitestMode: 'selected',
        nodeMode: 'selected',
        edgeMode,
        vitestFiles,
        nodeFiles,
        edgeFiles,
        edgeEntrypoints,
        inventoryCounts: {
            vitest: inventory.vitest.length,
            node: inventory.node.length,
            edge: inventory.edge.length,
        },
        reasons,
    }
}

const runCommand = (bin, args, cwd = ROOT) =>
    new Promise((resolve) => {
        const child = spawn(bin, args, { cwd, stdio: 'inherit' })
        child.on('error', (error) => {
            console.error(error.message)
            resolve(1)
        })
        child.on('close', (code) => resolve(code ?? 1))
    })

async function executePlan(plan, root = ROOT) {
    console.log(
        `CI test plan (${plan.mode}): vitest ${plan.vitestFiles.length}/${plan.inventoryCounts.vitest} (${plan.vitestMode}), `
        + `node ${plan.nodeFiles.length}/${plan.inventoryCounts.node} (${plan.nodeMode}), python 1/1`,
    )
    for (const reason of plan.reasons.slice(0, 20)) console.log(`  - ${reason}`)
    if (plan.reasons.length > 20) console.log(`  - ... (+${plan.reasons.length - 20} more)`)

    if (plan.mode === 'full') {
        return runChecks(['test:vitest', 'test:python', 'test:node'])
    }

    const tasks = []
    if (plan.vitestFiles.length > 0) {
        tasks.push({
            label: `vitest (${plan.vitestFiles.length} files)`,
            run: () => runCommand(path.join(root, 'node_modules/.bin/vitest'), ['run', ...plan.vitestFiles], root),
        })
    }
    if (plan.nodeFiles.length > 0) {
        tasks.push({
            label: `node (${plan.nodeFiles.length} files)`,
            run: () => runCommand(process.execPath, ['--test', ...plan.nodeFiles], root),
        })
    }
    tasks.push({
        label: 'python',
        run: () => runCommand('python3', ['-m', 'unittest', 'discover', '-s', 'scripts/mutation/live', '-p', 'test_*.py'], root),
    })

    let exitCode = 0
    for (const task of tasks) {
        console.log(`RUN ${task.label}`)
        const status = await task.run()
        console.log(status === 0 ? `PASS ${task.label}` : `FAIL ${task.label} (exit ${status})`)
        if (status !== 0) exitCode = status
    }
    return exitCode
}

function parseCliArgs(argv) {
    const options = { event: 'pull_request', base: '', head: '', files: null, local: false, run: false, json: false, edgeOnly: false }
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index]
        if (token === '--event') { options.event = argv[++index] ?? '' }
        else if (token === '--base') { options.base = argv[++index] ?? '' }
        else if (token === '--head') { options.head = argv[++index] ?? '' }
        else if (token === '--files') {
            options.files = (argv[++index] ?? '').split(',').map((item) => item.trim()).filter(Boolean)
        }
        else if (token === '--local') { options.local = true; options.event = 'local' }
        else if (token === '--run') { options.run = true }
        else if (token === '--json') { options.json = true }
        else if (token === '--edge-only') { options.edgeOnly = true }
    }
    return options
}

async function main() {
    const options = parseCliArgs(process.argv.slice(2))
    const changedFiles = options.files
        ?? (options.local
            ? localChangedFiles(ROOT)
            : options.event === 'pull_request'
                ? diffChangedFiles(options.base, options.head, ROOT)
                : null)
    const plan = computeTestPlan({ event: options.event, changedFiles, root: ROOT })

    if (options.json) {
        console.log(JSON.stringify(plan, null, 2))
        return
    }
    if (options.edgeOnly) {
        console.log(JSON.stringify({
            edgeMode: plan.edgeMode,
            edgeFiles: plan.edgeFiles,
            edgeEntrypoints: plan.edgeEntrypoints,
        }))
        return
    }
    if (options.run) {
        process.exitCode = await executePlan(plan, ROOT)
        return
    }
    console.log(
        `CI test plan (${plan.mode}): vitest=${plan.vitestFiles.length}/${plan.inventoryCounts.vitest} node=${plan.nodeFiles.length}/${plan.inventoryCounts.node} edge=${plan.edgeFiles.length}/${plan.inventoryCounts.edge} (${plan.edgeMode})`,
    )
    for (const reason of plan.reasons) console.log(`  - ${reason}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await main()
}
