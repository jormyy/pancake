import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const before = path.join(root, 'tools/parity/base')
const extensions = ['.web.tsx', '.web.ts', '.tsx', '.ts', '.web.js', '.js', '.mjs', '.json']
const sourceExtensions = ['.tsx', '.ts', '.module.css', '.css', '']

/** Inside base/, imports prefer the base version of a file when one was materialized, else the checkout's. */
function preferBaseSources() {
    return {
        name: 'parity-prefer-base',
        enforce: 'pre',
        resolveId(source, importer) {
            if (!importer?.startsWith(before)) return null
            // The alias plugin runs first, so `@/x` arrives as the checkout's absolute path.
            const relative = source.startsWith('@/') ? source.slice(2)
                : source.startsWith(`${root}/`) && !source.startsWith(`${before}/`) ? path.relative(root, source)
                : source.startsWith('.') ? path.relative(before, path.resolve(path.dirname(importer), source)) : null
            if (!relative || relative.startsWith('..')) return null
            for (const base of [before, root]) {
                for (const extension of sourceExtensions) {
                    const candidate = path.join(base, relative + extension)
                    if (extension !== '' && existsSync(candidate)) return candidate
                }
            }
            // Unchanged imports without a source extension (packages' subpaths, JSON) resolve from the checkout.
            return this.resolve(source.startsWith('@/') ? source : path.join(root, relative), path.join(root, 'index.ts'), { skipSelf: true })
        },
    }
}

export default defineConfig({
    root,
    plugins: [preferBaseSources()],
    // Shared modules read process.env like the app build. The gallery makes no requests, so placeholders do.
    define: {
        __DEV__: 'true',
        global: 'globalThis',
        'process.env.NODE_ENV': '"development"',
        'process.env.EXPO_PUBLIC_SUPABASE_URL': '"http://127.0.0.1:9"',
        'process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY': '"parity"',
        'process.env.EXPO_PUBLIC_API_URL': '"http://127.0.0.1:9/functions/v1/api"',
        'process.env': '{}',
    },
    optimizeDeps: { rolldownOptions: { resolve: { extensions }, transform: { define: { global: 'globalThis' } } } },
    resolve: {
        extensions,
        alias: [
            { find: /^react-native$/, replacement: 'react-native-web' },
            { find: /^@\/hooks\/use-league-timezone$/, replacement: `${root}/tools/parity/stubs/use-league-timezone.ts` },
            { find: /^@\/contexts\/league-context$/, replacement: `${root}/tools/parity/stubs/league-context.ts` },
            { find: /^@\/hooks\/use-auth$/, replacement: `${root}/tools/parity/stubs/use-auth.ts` },
            { find: /^@pancake\/core$/, replacement: `${root}/core/src/index.ts` },
            { find: /^@\//, replacement: `${root}/` },
        ],
    },
    server: { host: '127.0.0.1', port: Number(process.env.PARITY_PORT ?? 59951), strictPort: true },
})
