import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
    envDir: false,
    test: {
        globals: true,
        setupFiles: ['tests/helpers/vector-icons-mock.ts'],
        environment: 'node',
        env: {
            EXPO_PUBLIC_API_URL: 'http://127.0.0.1:54321/functions/v1/api',
            EXPO_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
            EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiJ9.sig',
        },
        include: ['scripts/bench/sub10ms.bench.ts'],
    },
    resolve: {
        alias: {
            '@': path.resolve(__dirname, '../..'),
        },
    },
})
