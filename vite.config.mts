import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { pathToFileURL } from 'node:url'
import { build, defineConfig, loadEnv, type Manifest, type Plugin } from 'vite'
import type { DocumentAssets } from './web/document'
import { STATIC_DOCUMENTS } from './web/static-documents'

const require = createRequire(import.meta.url)
const root = import.meta.dirname
const ENTRY = 'web/main.tsx'

type RenderModule = { renderDocument: (pathname: string, assets: DocumentAssets) => string }

function validateIconSubset() {
    const { collectMaterialIconNames } = require('./assets/fonts/collect-icons.js')
    const shippedGlyphs = require('./assets/fonts/MaterialIcons.glyphs.json')
    for (const [name, point] of Object.entries(collectMaterialIconNames(root))) {
        if (shippedGlyphs[name] !== point) {
            throw new Error(`MaterialIcons subset is missing ${name}. Regenerate assets/fonts using assets/fonts/README.md.`)
        }
    }
}

function collectImports(manifest: Manifest, key: string, seen = new Set<string>()) {
    for (const child of manifest[key]?.imports ?? []) {
        if (seen.has(child)) continue
        seen.add(child)
        collectImports(manifest, child, seen)
    }
    return seen
}

function buildAssets(manifest: Manifest): DocumentAssets {
    const entry = manifest[ENTRY]
    if (!entry) throw new Error(`Vite manifest has no ${ENTRY} entry`)
    const imports = [...collectImports(manifest, ENTRY)]
    const css = [entry, ...imports.map(key => manifest[key])].flatMap(chunk => chunk?.css ?? [])
    return {
        script: `/${entry.file}`,
        modulePreloads: imports.map(key => `/${manifest[key].file}`),
        stylesheets: [...new Set(css)].map(file => `/${file}`),
        fonts: (entry.assets ?? []).filter(file => file.endsWith('.woff2')).map(file => `/${file}`),
    }
}

/** Bundles web/render-document.tsx for Node; react-native-web stays external so Node loads its CommonJS build. */
async function loadDocumentRenderer(mode: string): Promise<RenderModule> {
    const outDir = path.join(root, 'node_modules/.cache/pancake-document')
    await build({
        configFile: path.join(root, 'vite.config.mts'),
        mode,
        logLevel: 'warn',
        publicDir: false,
        build: { ssr: path.join(root, 'web/render-document.tsx'), outDir, emptyOutDir: true, manifest: false, rollupOptions: { input: path.join(root, 'web/render-document.tsx'), output: { entryFileNames: 'render-document.mjs' } } },
    })
    return import(`${pathToFileURL(path.join(outDir, 'render-document.mjs')).href}?t=${Date.now()}`)
}

/** Serves and prerenders the HTML document that replaces Expo Router's +html.tsx static output. */
function pancakeDocument(): Plugin {
    let outDir = 'dist'
    let ssrBuild = false
    let mode = 'production'
    return {
        name: 'pancake-document',
        configResolved(config) {
            outDir = path.resolve(config.root, config.build.outDir)
            mode = config.mode
            ssrBuild = !!config.build.ssr
        },
        buildStart() {
            if (!ssrBuild) validateIconSubset()
        },
        configureServer(server) {
            let renderer: Promise<RenderModule> | null = null
            const documentFiles = /\/(?:web\/(?:document|render-document)\.tsx|constants\/(?:boot-shell|tokens)\.ts|components\/auth\/)/
            server.watcher.on('change', file => { if (documentFiles.test(file)) renderer = null })
            return () => server.middlewares.use(async (request, response, next) => {
                const accept = request.headers.accept ?? ''
                if (request.method !== 'GET' || !accept.includes('text/html')) return next()
                try {
                    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
                    renderer ??= loadDocumentRenderer(server.config.mode)
                    const { renderDocument } = await renderer
                    const html = renderDocument(pathname, { script: `/${ENTRY}`, modulePreloads: [], stylesheets: [], fonts: [] })
                    response.setHeader('Content-Type', 'text/html; charset=utf-8')
                    response.end(await server.transformIndexHtml(request.url ?? '/', html))
                } catch (error) {
                    renderer = null
                    next(error)
                }
            })
        },
        async closeBundle() {
            if (ssrBuild || this.meta.watchMode) return
            const manifest = JSON.parse(await readFile(path.join(outDir, '.vite/manifest.json'), 'utf8')) as Manifest
            // The manifest only feeds prerendering; keep it out of the deployed artifact.
            await rm(path.join(outDir, '.vite'), { recursive: true, force: true })
            const assets = buildAssets(manifest)
            const { renderDocument } = await loadDocumentRenderer(mode)
            for (const { pathname, file } of STATIC_DOCUMENTS) {
                const target = path.join(outDir, file)
                await mkdir(path.dirname(target), { recursive: true })
                await writeFile(target, renderDocument(pathname, assets))
            }
        },
    }
}

export default defineConfig(({ mode }) => {
    // EXPO_NO_DOTENV=1 keeps .env files (which may point at production) out of isolated test builds.
    const env = process.env.EXPO_NO_DOTENV === '1'
        ? Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[0].startsWith('EXPO_PUBLIC_') && entry[1] !== undefined))
        : loadEnv(mode, root, 'EXPO_PUBLIC_')
    const production = mode === 'production'
    return {
        envDir: false,
        publicDir: 'public',
        define: {
            __DEV__: JSON.stringify(!production),
            // React Native libraries (FlashList timers) read the `global` object that Metro defined.
            global: 'globalThis',
            'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development'),
            ...Object.fromEntries(Object.entries(env).map(([key, value]) => [`process.env.${key}`, JSON.stringify(value)])),
        },
        resolve: {
            alias: [
                { find: /^react-native$/, replacement: 'react-native-web' },
                { find: /^@\//, replacement: `${root}/` },
                { find: /^@pancake\/core$/, replacement: `${root}/core/src/index.ts` },
            ],
            extensions: ['.web.tsx', '.web.ts', '.tsx', '.ts', '.web.js', '.js', '.mjs', '.json'],
        },
        ssr: { external: ['react-native-web'] },
        optimizeDeps: {
            rolldownOptions: { transform: { define: { global: 'globalThis' } }, resolve: { extensions: ['.web.js', '.web.ts', '.web.tsx', '.js', '.mjs', '.ts', '.tsx', '.json'] } },
        },
        plugins: [
            react(),
            babel({ presets: [reactCompilerPreset()] }),
            pancakeDocument(),
        ],
        build: {
            outDir: 'dist',
            emptyOutDir: true,
            manifest: true,
            sourcemap: false,
            rollupOptions: { input: path.join(root, ENTRY) },
        },
    }
})
