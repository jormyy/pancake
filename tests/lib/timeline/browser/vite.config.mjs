import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

export default defineConfig({
    root,
    define: { __DEV__: 'true' },
    resolve: { alias: [
        { find: '@/lib/supabase', replacement: path.join(root, 'tests/lib/timeline/browser/supabase.ts') },
        { find: '@', replacement: root },
    ] },
    server: { host: '127.0.0.1', port: 59931, strictPort: true },
})
