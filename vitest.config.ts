import { defineConfig } from 'vitest/config'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import babel from '@rolldown/plugin-babel'
import { reactCompilerPreset } from '@vitejs/plugin-react'

// Compile app, components, contexts, and hooks with the same React Compiler preset as vite.config.mts,
// so render-time clock bugs that uncompiled unit tests hide fail here too.
// Exclude tests, node_modules, and the seven files whose existing tests either mutate mocked hook state in place
// (app/_layout, WebTabShell, lineup, league, players) or assert uncompiled Avatar re-renders (PlayerSearchItem, PlayerRow).
const REACT_COMPILER_INCLUDE = /(?:^|\/)(?:app|components|contexts|hooks)\/.*\.(?:ts|tsx)$/
const REACT_COMPILER_EXCLUDE = [
    /(?:^|\/)(?:tests|node_modules)\//,
    /(?:^|\/)app\/_layout\.tsx$/,
    /(?:^|\/)components\/PlayerSearchItem\.tsx$/,
    /(?:^|\/)components\/ui\/PlayerRow\.tsx$/,
    /(?:^|\/)components\/navigation\/WebTabShell\.tsx$/,
    /(?:^|\/)components\/screens\/modals\/lineup\.tsx$/,
    /(?:^|\/)components\/screens\/tabs\/(?:league|players)\.tsx$/,
]

// Kept as a literal include list for tests/guards/test-wiring.test.ts; each project below
// owns a disjoint subset of these exact files so every test runs once.
const TEST_ROOT_SCOPE = {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'core/tests/**/*.test.ts'],
}
void TEST_ROOT_SCOPE

// Files that mock modules, use happy-dom/jsdom, or touch shared session/browser singletons
// run in the isolated worker lane; pure unit tests reuse warm workers (isolate: false).
const ISOLATION_SIGNAL = /@vitest-environment\s+(?:happy-dom|jsdom)|\bvi\.(?:mock|doMock|unmock|stubGlobal|stubEnv|resetModules)\s*\(|\bsetSessionOwner\b|\bclearSessionCaches\b|\bconfigureMutationReplay\b|\bresetScreenViewCache\b/

function partitionTestFiles(rootDir: string): { fast: string[]; isolated: string[] } {
    const fast: string[] = []
    const isolated: string[] = []
    const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) {
                walk(full)
                continue
            }
            if (!/\.test\.tsx?$/.test(entry.name)) continue
            const rel = path.relative(rootDir, full).split(path.sep).join('/')
            if (rel.endsWith('.tsx')) {
                isolated.push(rel)
                continue
            }
            const source = readFileSync(full, 'utf8')
            if (ISOLATION_SIGNAL.test(source)) isolated.push(rel)
            else fast.push(rel)
        }
    }
    walk(path.join(rootDir, 'tests'))
    walk(path.join(rootDir, 'core/tests'))
    return { fast: fast.sort(), isolated: isolated.sort() }
}

const { fast, isolated } = partitionTestFiles(__dirname)

const sharedPlugins = [babel({
    include: REACT_COMPILER_INCLUDE,
    exclude: REACT_COMPILER_EXCLUDE,
    presets: [reactCompilerPreset()],
})]

const sharedResolve = {
    alias: {
        '@': path.resolve(__dirname, '.'),
    },
}

const projectTestDefaults = {
    globals: true,
    setupFiles: ['tests/helpers/vector-icons-mock.ts', 'tests/helpers/dom-setup.ts'],
    environment: 'node' as const,
    env: {
        EXPO_PUBLIC_API_URL: 'http://127.0.0.1:54321/functions/v1/api',
    },
    // DOM tests opt in per file with `// @vitest-environment happy-dom`.
    css: { include: [/\.module\.css$/], modules: { classNameStrategy: 'non-scoped' as const } },
}

export default defineConfig({
    envDir: false,
    plugins: sharedPlugins,
    test: {
        projects: [
            {
                plugins: sharedPlugins,
                resolve: sharedResolve,
                test: {
                    ...projectTestDefaults,
                    name: 'fast',
                    include: fast,
                    exclude: ['node_modules/**', ...isolated],
                    isolate: false,
                },
            },
            {
                plugins: sharedPlugins,
                resolve: sharedResolve,
                test: {
                    ...projectTestDefaults,
                    name: 'isolated',
                    include: isolated,
                    exclude: ['node_modules/**', ...fast],
                    isolate: true,
                },
            },
        ],
    },
    resolve: sharedResolve,
})
