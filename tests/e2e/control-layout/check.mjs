import assert from 'node:assert/strict'
import path from 'node:path'
import { readdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { build } from 'vite'
import { contrastRatio } from '../../helpers/contrast.mjs'

// Use the real screens and CSS cascade without a league, a running server or a live chunk failure.
const fixture = file => path.join(import.meta.dirname, file)
const compiled = await build({
    configFile: false, envDir: false, logLevel: 'error', publicDir: false,
    define: {
        __DEV__: 'false', 'process.env': '{}', 'process.env.NODE_ENV': '"production"',
        'process.env.EXPO_PUBLIC_SUPABASE_URL': '"http://127.0.0.1:54321"',
        'process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY': '"unused-test-key"',
    },
    resolve: { alias: [
        { find: /^@\/(hooks\/use-(commissioner-settings-controller|auth)|contexts\/league-context)$/, replacement: fixture('settings.ts') },
        { find: '@', replacement: process.cwd() },
    ] },
    build: { write: false, lib: { entry: fixture('fixture.tsx'), formats: ['iife'], name: 'Controls' } },
})
const assets = [compiled].flat().flatMap(result => {
    if (!('output' in result)) throw new Error('Expected an in-memory build')
    return result.output
})

async function target(locator, lock) {
    await locator.scrollIntoViewIfNeeded()
    return locator.evaluate((node, fullSquare) => {
        const { width, height, left, top, right } = node.getBoundingClientRect()
        if (width < 44 || height < 44 || left < 0 || right > innerWidth || node.scrollWidth > node.clientWidth + 1) {
            return `clipped or undersized: ${width} × ${height} at ${left}`
        }
        const owns = (x, y) => document.elementFromPoint(x, y)?.closest('button,input') === node
        // Chromium rounds half pixels up. Sample all integer CSS coordinates in the half-open lock box.
        if (fullSquare) {
            for (let y = Math.ceil(top); y < top + height; y++) for (let x = Math.ceil(left); x < right; x++) {
                if (!owns(x, y)) return `miss at ${x - left}, ${y - top}`
            }
        } else {
            for (const [x, y] of [[2, height / 2], [width - 2, height / 2], [width / 2, 2], [width / 2, height - 2], [width / 2, height / 2]]) {
                if (!owns(left + x, top + y)) return `miss at ${x}, ${y}`
            }
        }
        return null
    }, lock)
}

async function contrast(locator) {
    const [ink, surface] = await locator.evaluate(node => {
        let bg = node
        while (bg && getComputedStyle(bg).backgroundColor === 'rgba(0, 0, 0, 0)') bg = bg.parentElement
        return [getComputedStyle(node).color, getComputedStyle(bg).backgroundColor]
    })
    return contrastRatio(ink, surface)
}

const files = readdirSync(fixture('samples'))
const samples = files.filter(file => file.endsWith('.tsx')).map(file => file.slice(0, -4))
assert.deepEqual(files.filter(file => file.endsWith('.mjs')).sort(), samples.map(name => `${name}.mjs`).sort(), 'Each layout needs a fixture and a check')
const browser = await chromium.launch()
try {
    const failures = []
    for (const theme of ['light', 'dark']) for (const width of [320, 768]) {
        const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true, timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })
        await page.clock.setFixedTime(new Date('2026-11-01T23:00:00Z'))
        page.setDefaultTimeout(5000)
        page.on('pageerror', error => failures.push(error.message))
        await page.route('**/*', route => route.request().isNavigationRequest()
            ? route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-theme="${theme}"><style>body{margin:0}</style><div id="root"></div></html>` })
            : route.abort())
        async function show(name) {
            await page.goto(`http://127.0.0.1/${name}`)
            for (const asset of assets) if (asset.type === 'asset' && asset.fileName.endsWith('.css')) await page.addStyleTag({ content: String(asset.source) })
            for (const asset of assets) if (asset.type === 'chunk' && asset.isEntry) await page.addScriptTag({ content: asset.code })
        }
        await show('')
        const text = label => page.getByText(label, { exact: true })
        for (const label of ['This screen could not load.', 'Retry', 'On', 'Skipped']) {
            const ratio = await contrast(text(label))
            if (ratio < 4.5) failures.push(`${theme} ${width} ${label}: ${ratio.toFixed(2)}:1`)
        }
        for (const name of ['Retry', 'Locked by a pending waiver claim', 'Cancel claim for Jordan Smith', 'Left start date', 'Left end date',
            'Right start date', 'Right end date', 'J', 'South Bay Invitational Basketball Club']) {
            const control = name.endsWith('date') ? page.getByLabel(name) : page.getByRole('button', { name, exact: true })
            const problem = await target(control, name === 'Locked by a pending waiver claim')
            if (problem) failures.push(`${theme} ${width} ${name}: ${problem}`)
        }
        // Interpreting the NBA calendar date as a UTC instant moves this game to Oct 22 in California.
        const day = await page.getByTestId('game-log-row-stat').locator('span').first().textContent()
        if (day !== 'Oct 23') failures.push(`${theme} ${width}: game date moved to ${day}`)
        const messages = []
        page.on('dialog', async dialog => { messages.push(dialog.message().trim()); await dialog.dismiss() })
        const lock = page.getByRole('button', { name: 'Locked by a pending waiver claim' })
        const cancel = page.getByRole('button', { name: 'Cancel claim for Jordan Smith', exact: true })
        await lock.scrollIntoViewIfNeeded()
        const box = await lock.boundingBox()
        await page.touchscreen.tap(box.x + box.width - 2, box.y + box.height / 2)
        if (!await cancel.isVisible()) failures.push(`${theme} ${width}: lock cancelled the claim`)
        else {
            const adjacent = await cancel.boundingBox()
            await page.touchscreen.tap(adjacent.x + 2, adjacent.y + adjacent.height / 2)
            if (await cancel.isVisible()) failures.push(`${theme} ${width}: Cancel did not receive its edge tap`)
        }
        if (messages.join() !== 'Locked by a pending waiver claim') failures.push(`${theme} ${width}: expected just one lock explanation`)
        for (const name of samples) {
            const { default: check } = await import(`./samples/${name}.mjs`)
            await page.setViewportSize({ width, height: 844 })
            await show(name)
            await check({ page, width, theme, target, contrast, failures })
        }
        await page.close()
    }
    assert.deepEqual(failures, [])
    console.log(`Control layout: touch, contrast, local game dates and ${samples.join(', ')} passed at 320 and 768 px in both themes`)
} finally {
    await browser.close()
}
