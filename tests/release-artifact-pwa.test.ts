import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { stampReleaseProvenance } from '../scripts/stamp-release-provenance.mjs'
import { FRONTEND_DEPLOYMENT_INPUTS } from './e2e/release-provenance.mjs'
import { readPwaRelease } from './e2e/pwa-update-release.mjs'

it('binds the page, worker and immutable public URLs to one repeatable release', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'pwa-release-'))
    try {
        await mkdir(path.join(root, 'dist/assets'), { recursive: true })
        for (const input of FRONTEND_DEPLOYMENT_INPUTS) await writeFile(path.join(root, input), '{}')
        const html = '<meta name="pancake-release" content="pancake-build"><link rel="manifest" href="/manifest.webmanifest"><img src="/boot-logo.png"><script src="/assets/main-app.js"></script>'
        for (const file of ['index.html', 'sign-in.html']) await writeFile(path.join(root, 'dist', file), html)
        await writeFile(path.join(root, 'dist/assets/main-app.js'), 'globalThis.release = true')
        await writeFile(path.join(root, 'dist/boot-logo.png'), 'logo')
        await writeFile(path.join(root, 'dist/pwa-192.png'), 'icon')
        await writeFile(path.join(root, 'dist/manifest.webmanifest'), JSON.stringify({ id: '/', scope: '/', start_url: '/', icons: [{ src: '/pwa-192.png' }] }))
        await writeFile(path.join(root, 'dist/sw.js'), await readFile('public/sw.js'))
        const first = await stampReleaseProvenance({ root, commitSha: 'a'.repeat(40) })
        const release = await readPwaRelease(path.join(root, 'dist'))
        const exported = await readFile(path.join(root, 'dist/index.html'), 'utf8')
        expect(exported).toContain(`content="${release.version}"`)
        const manifestUrl = /href="([^"]+)"/.exec(exported)![1]
        expect(manifestUrl).toMatch(/^\/assets\/pwa\/manifest\.[a-f0-9]{32}\.webmanifest$/)
        const manifest = JSON.parse(await readFile(path.join(root, 'dist', manifestUrl), 'utf8'))
        expect(manifest).toMatchObject({ id: '/', scope: '/', start_url: '/' })
        expect(manifest.icons[0].src).toMatch(/^\/assets\/pwa\/pwa-192\.[a-f0-9]{32}\.png$/)
        expect(Object.keys(release.bootHashes)).toEqual(expect.arrayContaining([manifestUrl, expect.stringMatching(/boot-logo\.[a-f0-9]{32}\.png$/)]))
        const second = await stampReleaseProvenance({ root, commitSha: 'a'.repeat(40) })
        expect(second.bundleDigest).toBe(first.bundleDigest)
        await writeFile(path.join(root, 'dist', manifestUrl), '{}')
        await expect(readPwaRelease(path.join(root, 'dist'))).rejects.toThrow(/bytes differ/)
        expect(createHash('sha256').update('{}').digest('hex')).not.toBe(release.bootHashes[manifestUrl])
    } finally { await rm(root, { recursive: true, force: true }) }
})

it('boots from the bundler-hashed entry URL without re-addressing it', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'pwa-entry-'))
    try {
        await mkdir(path.join(root, 'dist/assets'), { recursive: true })
        for (const input of FRONTEND_DEPLOYMENT_INPUTS) await writeFile(path.join(root, input), '{}')
        await writeFile(path.join(root, 'dist/manifest.webmanifest'), '{}')
        await writeFile(path.join(root, 'dist/sw.js'), await readFile('public/sw.js'))
        const html = '<link rel="manifest" href="/manifest.webmanifest"><script type="module" src="/assets/main-Ab12_x.js"></script>'
        for (const file of ['index.html', 'sign-in.html']) await writeFile(path.join(root, 'dist', file), html)
        await writeFile(path.join(root, 'dist/assets/main-Ab12_x.js'), "import('./league-Cd34.js')")
        await stampReleaseProvenance({ root, commitSha: 'a'.repeat(40) })
        const exported = await readFile(path.join(root, 'dist/index.html'), 'utf8')
        expect(/src="([^"]+)"/.exec(exported)![1]).toBe('/assets/main-Ab12_x.js')
        const release = await readPwaRelease(path.join(root, 'dist'))
        expect(Object.keys(release.bootHashes)).toContain('/assets/main-Ab12_x.js')
    } finally { await rm(root, { recursive: true, force: true }) }
})

it('includes shared document code in the verified boot and retained asset manifests', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'pwa-document-'))
    try {
        await mkdir(path.join(root, 'dist/assets'), { recursive: true })
        for (const input of FRONTEND_DEPLOYMENT_INPUTS) await writeFile(path.join(root, input), '{}')
        const css = '.shared{color:red;}\n'.repeat(80)
        const script = `globalThis.booted = true;${'\n'.repeat(1100)}`
        const html = `<meta name="pancake-release" content="pancake-build"><style id="react-native-stylesheet">${css}</style><script>${script}</script><script src="/assets/main-app.js"></script>`
        for (const file of ['index.html', 'sign-in.html']) await writeFile(path.join(root, 'dist', file), html)
        await writeFile(path.join(root, 'dist/assets/main-app.js'), 'globalThis.release = true')
        await writeFile(path.join(root, 'dist/sw.js'), await readFile('public/sw.js'))
        const first = await stampReleaseProvenance({ root, commitSha: 'a'.repeat(40) })
        const release = await readPwaRelease(path.join(root, 'dist'))
        expect(Object.keys(release.bootHashes).filter(url => url.startsWith('/assets/document/'))).toHaveLength(1)
        expect((await stampReleaseProvenance({ root, commitSha: 'a'.repeat(40) })).bundleDigest).toBe(first.bundleDigest)
        const exported = await readFile(path.join(root, 'dist/index.html'), 'utf8')
        expect(exported).toContain(`<style id="react-native-stylesheet">${css}</style>`)
        expect(exported).not.toContain(script)
    } finally { await rm(root, { recursive: true, force: true }) }
})

it('precaches Vite modulepreload JS chunks and preloaded hyphen-hashed Outfit fonts regardless of link attribute order', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'pwa-vite-precache-'))
    try {
        await mkdir(path.join(root, 'dist/assets'), { recursive: true })
        for (const input of FRONTEND_DEPLOYMENT_INPUTS) await writeFile(path.join(root, input), '{}')
        const html = [
            '<meta name="pancake-release" content="pancake-build">',
            '<link rel="preload" href="/assets/Outfit_500Medium-DE6gTLto.woff2" as="font" type="font/woff2" crossorigin="anonymous">',
            '<link as="font" href="/assets/Outfit_700Bold-C6xnXYK5.woff2" rel="preload" type="font/woff2">',
            '<link rel="preload" href="/assets/pancake_logo-AXgoJd95.png" as="image">',
            '<link rel="manifest" href="/manifest.webmanifest">',
            '<link href="/assets/main-DkWkFmY6.css" rel="stylesheet">',
            '<link rel="modulepreload" href="/assets/rolldown-runtime-BLXQ4ufn.js" crossorigin="">',
            '<link href="/assets/deferred-screens-xfU_MsM-.js" rel="modulepreload">',
            '<link rel="modulepreload" href="https://cdn.example.com/off-origin.js">',
            '<script type="module" crossorigin="" src="/assets/main-Ab12_x.js"></script>',
        ].join('')
        for (const file of ['index.html', 'sign-in.html']) await writeFile(path.join(root, 'dist', file), html)
        await writeFile(path.join(root, 'dist/manifest.webmanifest'), '{}')
        await writeFile(path.join(root, 'dist/assets/main-DkWkFmY6.css'), 'body{margin:0}')
        await writeFile(path.join(root, 'dist/assets/main-Ab12_x.js'), "import './rolldown-runtime-BLXQ4ufn.js'")
        await writeFile(path.join(root, 'dist/assets/rolldown-runtime-BLXQ4ufn.js'), 'export const r = 1')
        await writeFile(path.join(root, 'dist/assets/deferred-screens-xfU_MsM-.js'), 'export const d = 2')
        await writeFile(path.join(root, 'dist/assets/Outfit_500Medium-DE6gTLto.woff2'), 'font-500')
        await writeFile(path.join(root, 'dist/assets/Outfit_700Bold-C6xnXYK5.woff2'), 'font-700')
        await writeFile(path.join(root, 'dist/assets/Outfit_900Black-DE6gTLto.woff2'), 'unused-font')
        await writeFile(path.join(root, 'dist/assets/pancake_logo-AXgoJd95.png'), 'logo')
        await writeFile(path.join(root, 'dist/sw.js'), await readFile('public/sw.js'))

        await stampReleaseProvenance({ root, commitSha: 'a'.repeat(40) })
        const release = await readPwaRelease(path.join(root, 'dist'))
        const bootUrls = Object.keys(release.bootHashes)
        expect(bootUrls).toEqual(expect.arrayContaining([
            '/',
            '/assets/main-DkWkFmY6.css',
            '/assets/main-Ab12_x.js',
            '/assets/rolldown-runtime-BLXQ4ufn.js',
            '/assets/deferred-screens-xfU_MsM-.js',
            '/assets/Outfit_500Medium-DE6gTLto.woff2',
            '/assets/Outfit_700Bold-C6xnXYK5.woff2',
        ]))
        expect(bootUrls).not.toContain('https://cdn.example.com/off-origin.js')
        expect(bootUrls).not.toContain('/assets/pancake_logo-AXgoJd95.png')
        expect(bootUrls).not.toContain('/assets/Outfit_900Black-DE6gTLto.woff2')

        await rm(path.join(root, 'dist/assets/rolldown-runtime-BLXQ4ufn.js'))
        await expect(stampReleaseProvenance({ root, commitSha: 'a'.repeat(40) })).rejects.toThrow(/Required boot asset is missing/)
    } finally { await rm(root, { recursive: true, force: true }) }
})

it('matches Vite hyphen-hashed fonts referenced in app source including hyphens inside the 8-character hash', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'pwa-vite-fonts-'))
    try {
        await mkdir(path.join(root, 'dist/assets'), { recursive: true })
        await mkdir(path.join(root, 'constants'), { recursive: true })
        for (const input of FRONTEND_DEPLOYMENT_INPUTS) await writeFile(path.join(root, input), '{}')
        await writeFile(path.join(root, 'constants/tokens.ts'), "export const font = 'Outfit_600SemiBold'\n")
        const html = '<meta name="pancake-release" content="pancake-build"><link rel="manifest" href="/manifest.webmanifest"><script type="module" src="/assets/main-Ab12_x.js"></script>'
        for (const file of ['index.html', 'sign-in.html']) await writeFile(path.join(root, 'dist', file), html)
        await writeFile(path.join(root, 'dist/manifest.webmanifest'), '{}')
        await writeFile(path.join(root, 'dist/assets/main-Ab12_x.js'), 'globalThis.booted = true')
        await writeFile(path.join(root, 'dist/assets/Outfit_600SemiBold-xfU_MsM-.woff2'), 'font-600')
        await writeFile(path.join(root, 'dist/assets/Outfit_900Black-xfU_MsM-.woff2'), 'unused-font')
        await writeFile(path.join(root, 'dist/sw.js'), await readFile('public/sw.js'))

        await stampReleaseProvenance({ root, commitSha: 'a'.repeat(40) })
        const release = await readPwaRelease(path.join(root, 'dist'))
        const bootUrls = Object.keys(release.bootHashes)
        expect(bootUrls).toContain('/assets/Outfit_600SemiBold-xfU_MsM-.woff2')
        expect(bootUrls).not.toContain('/assets/Outfit_900Black-xfU_MsM-.woff2')
    } finally { await rm(root, { recursive: true, force: true }) }
})
