import { defineConfig } from 'vitest/config'
import path from 'path'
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

export default defineConfig({
    envDir: false,
    plugins: [babel({
        include: REACT_COMPILER_INCLUDE,
        exclude: REACT_COMPILER_EXCLUDE,
        presets: [reactCompilerPreset()],
    })],
    test: {
        globals: true,
        setupFiles: ['tests/helpers/vector-icons-mock.ts', 'tests/helpers/dom-setup.ts'],
        environment: 'node',
        env: {
            EXPO_PUBLIC_API_URL: 'http://127.0.0.1:54321/functions/v1/api',
        },
        include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'core/tests/**/*.test.ts'],
        // DOM tests opt in per file with `// @vitest-environment happy-dom`.
        css: { include: [/\.module\.css$/], modules: { classNameStrategy: 'non-scoped' } },
    },
    resolve: {
        alias: {
            '@': path.resolve(__dirname, '.'),
        },
    },
})
