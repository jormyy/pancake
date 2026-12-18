import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { defineConfig } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const extensions = ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.mjs', '.js', '.ts', '.jsx', '.tsx', '.json']

export default defineConfig({
    root,
    optimizeDeps: {
        rolldownOptions: {
            // Expo ships JSX in .js files and needs web-first resolution during prebundling too.
            moduleTypes: { '.js': 'jsx' },
            resolve: { extensions },
            transform: { define: { __DEV__: 'true', global: 'globalThis', 'process.env.EXPO_OS': '"web"' } },
            plugins: [{
                name: 'expo-type-declarations',
                transform(code, id) {
                    // Rolldown retains imports used only inside Expo's ambient namespace as runtime values.
                    if (!id.endsWith('/expo-modules-core/src/ts-declarations/global.ts')) return
                    return ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText
                },
            }],
        },
    },
    resolve: { extensions, alias: [
        { find: 'react-native-safe-area-context', replacement: path.join(root, 'tests/lib/timeline/browser/safe-area.ts') },
        { find: '@/lib/supabase', replacement: path.join(root, 'tests/lib/timeline/browser/supabase.ts') },
        { find: /^react-native$/, replacement: 'react-native-web' },
        { find: '@', replacement: root },
    ] },
    server: { host: '127.0.0.1', port: 59931, strictPort: true },
})
