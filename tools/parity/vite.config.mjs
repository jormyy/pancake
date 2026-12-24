import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const before = path.join(root, 'tools/parity/base')
const extensions = ['.web.tsx', '.web.ts', '.tsx', '.ts', '.web.js', '.js', '.mjs', '.json']
const sourceExtensions = ['.tsx', '.ts', '.module.css', '.css', '']

/** Inside base/, `@/x` prefers the base version of x when one was materialized. */
function preferBaseSources() {
    return {
        name: 'parity-prefer-base',
        enforce: 'pre',
        resolveId(source, importer) {
            if (!importer?.startsWith(before)) return null
            const relative = source.startsWith('@/') ? source.slice(2)
                : source.startsWith('.') ? path.relative(before, path.resolve(path.dirname(importer), source)) : null
            if (!relative || relative.startsWith('..')) return null
            for (const extension of sourceExtensions) {
                const candidate = path.join(before, relative + extension)
                if (existsSync(candidate) && !candidate.endsWith('/')) return candidate
            }
            return null
        },
    }
}

export default defineConfig({
    root,
    plugins: [preferBaseSources()],
    define: { __DEV__: 'true', global: 'globalThis' },
    optimizeDeps: { rolldownOptions: { resolve: { extensions }, transform: { define: { global: 'globalThis' } } } },
    resolve: {
        extensions,
        alias: [
            { find: /^react-native$/, replacement: 'react-native-web' },
            { find: /^@pancake\/core$/, replacement: `${root}/core/src/index.ts` },
            { find: /^@\//, replacement: `${root}/` },
        ],
    },
    server: { host: '127.0.0.1', port: Number(process.env.PARITY_PORT ?? 59951), strictPort: true },
})
