import { defineConfig } from 'vitest/config'
import path from 'path'
import babel from '@rolldown/plugin-babel'
import { reactCompilerPreset } from '@vitejs/plugin-react'

export default defineConfig({
    envDir: false,
    // The web build caches this hook's answer between renders. Without the same step a lock that never closes passes.
    plugins: [babel({ include: /hooks\/use-trade-window\.ts$/, presets: [reactCompilerPreset()] })],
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
