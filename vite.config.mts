import { hash } from 'node:crypto'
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

// Each module has the same local declaration order in the browser and document builds.
// A shared prefix compresses better than an independent random name for every selector.
function compactSelectors() {
    const modules = new Map<string, { file: string; names: Map<string, string> }>()
    return (name: string, file: string) => {
        const relative = path.relative(root, file).split(path.sep).join('/')
        const prefix = hash('sha256', relative, 'base64url').slice(0, 6)
        if (!modules.has(prefix)) modules.set(prefix, { file, names: new Map() })
        const scope = modules.get(prefix)!
        if (scope.file !== file) throw new Error(`CSS module collision between ${scope.file} and ${file}`)
        if (!scope.names.has(name)) scope.names.set(name, `_${prefix}${scope.names.size.toString(36)}`)
        return scope.names.get(name)!
    }
}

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
    // The app's single stylesheet is a manifest entry of its own, not a CSS file of the entry chunk.
    const css = Object.values(manifest).filter(chunk => chunk.file.endsWith('.css')).map(chunk => chunk.file)
    if (css.length !== 1) throw new Error(`Expected one stylesheet in the Vite manifest, found ${css.length}`)
    return {
        script: `/${entry.file}`,
        modulePreloads: imports.map(key => `/${manifest[key].file}`),
        stylesheets: css.map(file => `/${file}`),
        fonts: (entry.assets ?? []).filter(file => file.endsWith('.woff2')).map(file => `/${file}`),
    }
}

/** Bundles web/render-document.tsx for Node. */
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
        css: production ? { modules: { generateScopedName: compactSelectors() } } : undefined,
        define: {
            __DEV__: JSON.stringify(!production),
            'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development'),
            ...Object.fromEntries(Object.entries(env).map(([key, value]) => [`process.env.${key}`, JSON.stringify(value)])),
        },
        resolve: {
            alias: [
                { find: /^@\//, replacement: `${root}/` },
                { find: /^@pancake\/core$/, replacement: `${root}/core/src/index.ts` },
            ],
        },
        plugins: [
            react(),
            babel({ presets: [reactCompilerPreset()] }),
            pancakeDocument(),
        ],
        build: {
            outDir: 'dist',
            emptyOutDir: true,
            // One stylesheet, loaded with the document. Split CSS made every screen preloaded in the background
            // add a stylesheet, and each one recalculated every element's style.
            cssCodeSplit: false,
            manifest: true,
            sourcemap: false,
            rollupOptions: { input: path.join(root, ENTRY) },
        },
    }
})
