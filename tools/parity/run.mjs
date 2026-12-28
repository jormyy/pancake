// Renders each case with the base (default origin/main) and working-tree versions of the changed
// components, screenshots both in Chromium, and reports pixel differences.
// Usage: node tools/parity/run.mjs tools/parity/cases/Name.tsx [--base origin/main] [--out DIR] [--tolerance 0.0002]
import { execFileSync } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'
import { createServer } from 'vite'

const root = path.resolve(import.meta.dirname, '../..')
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    base: { type: 'string', default: 'origin/main' }, out: { type: 'string' }, tolerance: { type: 'string', default: '0.0002' },
} })
const casesFile = path.resolve(positionals[0] ?? '')
if (!positionals[0]) throw new Error('Pass a cases file, e.g. tools/parity/cases/ErrorBanner.tsx')
const out = path.resolve(values.out ?? path.join(os.tmpdir(), `parity-${path.basename(casesFile, path.extname(casesFile))}`))
// A few pixels of image and glyph resampling noise pass; a tint or shifted layout covers far more.
const tolerance = Number(values.tolerance)
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })

const before = path.join(root, 'tools/parity/base')
await rm(before, { recursive: true, force: true })
const sources = ['app', 'components', 'constants', 'contexts', 'hooks', 'lib', 'web']
const changed = git('diff', '--name-only', values.base, '--', ...sources).split('\n').filter(file => /\.(?:tsx?|css)$/.test(file))
for (const file of changed) {
    let content
    try { content = git('show', `${values.base}:${file}`) } catch { continue }
    await mkdir(path.dirname(path.join(before, file)), { recursive: true })
    await writeFile(path.join(before, file), content)
}
console.log(`Base ${values.base}: ${changed.length} changed source files materialized`)

/**
 * Loads the font every text element renders with and waits until the text stops changing and every font is ready and
 * painted. Portal content and dialogs opened from a timer mount after the page reports ready, and a face starts
 * loading only once text uses it.
 */
const settleFonts = async () => {
    const texts = () => [...document.querySelectorAll('body *')]
        .filter(node => [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim()))
    const fontOf = node => { const style = getComputedStyle(node); return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}` }
    const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()))
    let previous = ''
    for (let attempt = 0; attempt < 50; attempt++) {
        const nodes = texts()
        const fonts = [...new Set(nodes.map(fontOf))]
        await Promise.all(fonts.map(font => document.fonts.load(font).catch(() => [])))
        await document.fonts.ready
        await frame(); await frame()
        const signature = `${nodes.length}|${fonts.join(';')}`
        if (signature === previous && fonts.every(font => document.fonts.check(font))) return
        previous = signature
        await new Promise(resolve => setTimeout(resolve, 200))
    }
}

const server = await createServer({ configFile: path.join(root, 'tools/parity/vite.config.mjs'), logLevel: 'error' })
await server.listen()
const browser = await chromium.launch()
let failed = false
try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 2 })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    await page.goto(`${server.resolvedUrls.local[0]}tools/parity/?suite=${encodeURIComponent(path.basename(casesFile, path.extname(casesFile)))}`)
    await page.waitForSelector('[data-parity-ready]', { state: 'attached', timeout: 60000 }).catch(error => {
        throw new Error(`Gallery did not render: ${errors.join('\n') || error.message}`)
    })
    await page.evaluate(() => document.fonts.ready)
    // Remote images (team logos) finish loading before any screenshot.
    await page.waitForLoadState('networkidle')
    await page.evaluate(settleFonts)
    await mkdir(out, { recursive: true })
    const cases = await page.$$eval('[data-side="before"]', nodes => nodes.map(node => ({ name: node.getAttribute('data-case'), portal: node.getAttribute('data-portal') })))
    const suiteUrl = page.url()
    for (const { name, portal } of cases) {
        const shots = {}
        for (const side of ['before', 'after']) {
            const file = path.join(out, `${name}-${side}.png`)
            if (portal) {
                const viewport = JSON.parse(portal)
                const sidePage = await browser.newPage({ viewport, deviceScaleFactor: 2 })
                sidePage.on('pageerror', error => errors.push(`${name} ${side}: ${error.message}`))
                await sidePage.goto(`${suiteUrl}&case=${encodeURIComponent(name)}&side=${side}`)
                await sidePage.waitForSelector('[data-parity-ready]', { state: 'attached', timeout: 60000 })
                await sidePage.waitForLoadState('networkidle')
                await sidePage.evaluate(settleFonts)
                shots[side] = PNG.sync.read(await sidePage.screenshot({ path: file, animations: 'disabled' }))
                await sidePage.close()
            } else {
                // Both sides share this page and only one element can hold focus, so an autofocused field would show its
                // focus ring on one side only.
                await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
                const element = page.locator(`[data-case="${name}"][data-side="${side}"]`)
                shots[side] = PNG.sync.read(await element.screenshot({ path: file, animations: 'disabled' }))
            }
        }
        const { before: a, after: b } = shots
        if (a.width !== b.width || a.height !== b.height) {
            failed = true
            console.log(`FAIL ${name}: size ${a.width / 2}x${a.height / 2} -> ${b.width / 2}x${b.height / 2}`)
            continue
        }
        const diff = new PNG({ width: a.width, height: a.height })
        // The default perceptual threshold (0.1) misses faint tints such as a 13% background; 0.03 catches them and still
        // ignores image resampling noise.
        const pixels = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold: 0.03 })
        await writeFile(path.join(out, `${name}-diff.png`), PNG.sync.write(diff))
        const share = pixels / (a.width * a.height)
        const pass = share <= tolerance
        failed ||= !pass
        console.log(`${pass ? 'PASS' : 'FAIL'} ${name}: ${a.width / 2}x${a.height / 2}, ${pixels} differing pixels (${(share * 100).toFixed(3)}%)`)
    }
    if (errors.length) { failed = true; console.log(`Browser errors:\n${errors.join('\n')}`) }
    console.log(`Screenshots: ${out}`)
} finally {
    await browser.close()
    await server.close()
    await rm(before, { recursive: true, force: true })
}
process.exitCode = failed ? 1 : 0
