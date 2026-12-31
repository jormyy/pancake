import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { edgeTestPlan, edgeTests } from '../../scripts/check-edge-functions.mjs'

const ROOT = path.resolve(__dirname, '../..')

const TEST_FILE = /(?:^|\/)(?:[^/]*\.test\.(?:mjs|js|ts|tsx)|[^/]*\.spec\.(?:ts|mjs)|test_[^/]*\.py)$/

type TestWiring = {
    nodes: string[]
    pythons: string[]
    vitest?: string[]
    deno?: string[]
    exclusions: Record<string, string>
}

const splitWords = (command: string) => {
    const words: string[] = []
    let word = ''
    let quote = ''
    let substitution = 0
    for (const character of command) {
        if (quote) {
            if (character === quote) quote = ''
            else word += character
            continue
        }
        if (character === "'" || character === '"') {
            quote = character
            continue
        }
        if (character === '(' && word.endsWith('$')) {
            substitution += 1
            word += character
            continue
        }
        if (character === ')' && substitution > 0) {
            substitution -= 1
            word += character
            continue
        }
        if (/\s/.test(character) && substitution === 0) {
            if (word) words.push(word)
            word = ''
            continue
        }
        word += character
    }
    if (word) words.push(word)
    return words
}

const globPattern = (glob: string) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '__GLOBSTAR__').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/__GLOBSTAR__/g, '(?:.*/)?')}$`)

const expandFind = (expression: string, files: string[]) => {
    const words = splitWords(expression)
    const start = words.indexOf('find')
    if (start < 0) return []
    const directory = words[start + 1]
    const names: string[] = []
    const excluded: string[] = []
    for (let index = start + 2; index < words.length; index += 1) {
        if (words[index] !== '-name') continue
        const pattern = words[index + 1] ?? ''
        if (words[index - 1] === '!') excluded.push(pattern)
        else names.push(pattern)
    }
    const depthAt = words.indexOf('-maxdepth')
    const depth = depthAt < 0 ? Infinity : Number(words[depthAt + 1])
    return files.filter(file => {
        if (!file.startsWith(`${directory}/`)) return false
        const relative = file.slice(directory.length + 1)
        if (relative.split('/').length > depth) return false
        const name = path.posix.basename(file)
        return names.some(pattern => globPattern(pattern).test(name)) && !excluded.some(pattern => globPattern(pattern).test(name))
    })
}

const expandNode = (command: string, files: string[]) => splitWords(command).flatMap(word => {
    if (word.startsWith('$(') && word.endsWith(')')) return expandFind(word.slice(2, -1), files)
    if (word.includes('*') || word.includes('?')) return files.filter(file => globPattern(word).test(file))
    return [word]
})

const expandPython = (command: string, files: string[]) => {
    const words = splitWords(command)
    const discover = words.indexOf('discover')
    if (discover < 0) return []
    let directory = ''
    let pattern = 'test*.py'
    for (let index = discover + 1; index < words.length; index += 1) {
        if (words[index] === '-s') directory = words[index + 1] ?? ''
        else if (words[index] === '-p') pattern = words[index + 1] ?? ''
    }
    const matcher = globPattern(pattern)
    return files.filter(file => file.startsWith(`${directory}/`) && matcher.test(path.posix.basename(file)))
}

export const unwiredTests = (files: string[], wiring: TestWiring) => {
    const candidates = files.filter(file => TEST_FILE.test(file))
    const covered = new Set([
        ...(wiring.vitest ?? []),
        ...(wiring.deno ?? []).flatMap(command => expandNode(command, files)),
        ...wiring.nodes.flatMap(command => expandNode(command, files)),
        ...wiring.pythons.flatMap(command => expandPython(command, files)),
    ])
    return {
        unwired: candidates.filter(file => !covered.has(file) && !(file in wiring.exclusions)),
        stale: Object.keys(wiring.exclusions).filter(file => !files.includes(file) || covered.has(file)),
    }
}

const readScripts = () => JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts as Record<string, string>
export const reachableScriptNames = (scripts: Record<string, string>, roots: string[]) => {
    const reachable = new Set<string>()
    const queue = [...roots]
    while (queue.length > 0) {
        const name = queue.shift()!
        if (reachable.has(name) || typeof scripts[name] !== 'string') continue
        reachable.add(name)
        const command = scripts[name]
        for (const match of command.matchAll(/\bnpm run\s+([A-Za-z0-9:_.-]+)/g)) queue.push(match[1])
        const runner = /(?:^|\s)node\s+scripts\/run-checks\.mjs\s+(.+)$/.exec(command)
        if (runner) {
            for (const step of splitWords(runner[1])) {
                if (step === '--') break
                if (step in scripts) queue.push(step)
            }
        }
    }
    return reachable
}
function discoverVitestFiles() {
    // A glob in the config is not proof of discovery: both projects can exclude the same file.
    const specs: { file: string; projectName: string }[] = JSON.parse(execFileSync(process.execPath,
        ['node_modules/vitest/vitest.mjs', 'list', '--filesOnly', '--json'], { cwd: ROOT, encoding: 'utf8' }))
    const files = specs.map(spec => path.relative(ROOT, spec.file).split(path.sep).join('/'))
    expect(files.length, 'a test must not run in both lanes').toBe(new Set(files).size)
    const sharedClocks = specs.filter(spec => spec.projectName === 'fast'
        && /\bvi\.(?:useFakeTimers|setSystemTime)\s*\(/.test(readFileSync(spec.file, 'utf8')))
    expect(sharedClocks, 'fake timers cannot leak into a later file').toEqual([])
    return files
}
const readGateRoots = () => {
    const workflow = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')
    return [...workflow.matchAll(/\bnpm run\s+([A-Za-z0-9:_.-]+)/g)].map(match => match[1])
}

it('discovers every tracked offline test and type-checks database-only Edge tests even without a database', () => {
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
    const scripts = readScripts()
    const reachable = reachableScriptNames(scripts, readGateRoots())
    const commands = [...reachable].map(name => scripts[name])
    const gate = reachableScriptNames(scripts, ['check:gate'])
    const { unitTests, checked } = edgeTestPlan(edgeTests())
    expect(checked).toContain('supabase/functions/process-trades/activation.test.ts')
    const edge = reachable.has('check:edge-functions') && gate.has('check:edge-functions') ? [...unitTests, ...checked] : []
    expect(unwiredTests(files, {
        nodes: commands.filter(command => /\bnode\s+--test\b/.test(command)),
        pythons: commands.filter(command => /\bpython3\b[\s\S]*\bunittest\b/.test(command)),
        vitest: reachable.has('test:vitest') ? discoverVitestFiles() : [],
        deno: [...edge, ...commands.filter(command => /\bdeno\s+test\b/.test(command))],
        exclusions: {},
    })).toEqual({ unwired: [], stale: [] })
})

it('loads the npm workspaces without updating the Edge lockfile', () => {
    // An empty module checks the manifests without resolving or running any Edge imports.
    execFileSync('deno', ['eval', '--cached-only', '--frozen', '--lock=deno.lock', ''], { cwd: ROOT })
})

it('ignores an offline suite named only by a manual script and covers it once reachable', () => {
    const scripts: Record<string, string> = {
        'manual:x': 'node --test tests/zz.test.mjs',
        'check:gate': 'node scripts/run-checks.mjs check:suite',
        'check:suite': 'node scripts/run-checks.mjs check:empty',
        'check:empty': 'node -e ""',
        'test:node': 'node --test tests/zz.test.mjs',
    }
    const manual = reachableScriptNames(scripts, ['check:gate'])
    const wiring = (reachable: Set<string>) => ({
        nodes: [...reachable].map(name => scripts[name]).filter(command => /\bnode\s+--test\b/.test(command)),
        pythons: [],
        exclusions: {},
    })
    expect(unwiredTests(['tests/zz.test.mjs'], wiring(manual))).toEqual({ unwired: ['tests/zz.test.mjs'], stale: [] })
    scripts['check:suite'] = 'node scripts/run-checks.mjs test:node'
    expect(unwiredTests(['tests/zz.test.mjs'], wiring(reachableScriptNames(scripts, ['check:gate'])))).toEqual({ unwired: [], stale: [] })
})

it('runs the vitest, node and python suites from test', () => {
    const scripts = readScripts()
    expect(scripts.test).toContain('scripts/run-checks.mjs')
    expect(scripts.test).toContain('test:vitest')
    expect(scripts.test).toContain('test:node')
    expect(scripts.test).toContain('test:python')
})

it('reports a new unrun test and skips an excluded one', () => {
    const files = [
        'tools/verify/run.test.mjs',
        'tests/db/new.test.mjs',
        'tests/db/excluded.test.mjs',
        'scripts/mutation/live/test_old.py',
    ]
    expect(unwiredTests(files, {
        nodes: ['node --test tools/verify/*.test.mjs'],
        pythons: ["python3 -m unittest discover -s scripts/mutation/live -p 'test_*.py'"],
        exclusions: { 'tests/db/excluded.test.mjs': 'not run on base d635efe5; outside this change.' },
    })).toEqual({ unwired: ['tests/db/new.test.mjs'], stale: [] })
})

it('reports a new TypeScript or spec test that no suite runs', () => {
    expect(unwiredTests(['scripts/zz.test.ts', 'tests/zz.spec.ts', 'tests/covered.test.ts'], {
        nodes: [],
        pythons: [],
        vitest: ['tests/covered.test.ts'],
        exclusions: {},
    })).toEqual({ unwired: ['scripts/zz.test.ts', 'tests/zz.spec.ts'], stale: [] })
})

it('reports a stale exclusion that is missing or already run', () => {
    expect(unwiredTests(['tools/verify/run.test.mjs'], {
        nodes: ['node --test tools/verify/*.test.mjs'],
        pythons: [],
        exclusions: { 'tools/verify/run.test.mjs': 'already run.', 'tests/db/gone.test.mjs': 'missing.' },
    }).stale).toEqual(['tools/verify/run.test.mjs', 'tests/db/gone.test.mjs'])
})
