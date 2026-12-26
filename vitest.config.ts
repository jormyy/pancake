import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
    envDir: false,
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
