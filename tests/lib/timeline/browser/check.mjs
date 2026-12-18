import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'

const evidence = process.env.TIMELINE_EVIDENCE
if (!evidence) throw new Error('TIMELINE_EVIDENCE is required.')
await mkdir(evidence, { recursive: true })

async function checkTimeline(browser, name, viewport) {
    const page = await browser.newPage({ viewport })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto('http://127.0.0.1:59931/tests/lib/timeline/browser/')
    await page.getByText('Bid tied; the other team has priority.', { exact: true }).waitFor()
    await page.getByRole('tab', { name: 'Claims', exact: true }).click()
    if (await page.getByText('Trade executed', { exact: true }).count()) throw new Error('Claims filter includes a trade.')
    await page.getByRole('button', { name: 'Load older activity', exact: true }).click()
    await page.getByText('Waiver claim awarded', { exact: true }).waitFor()
    await page.getByRole('tab', { name: 'Trades', exact: true }).click()
    await page.getByText('The other manager sent a counteroffer.', { exact: true }).waitFor()
    await page.getByRole('tab', { name: 'All', exact: true }).click()
    await page.getByText('Lineup auto-set', { exact: true }).waitFor()
    await page.getByText('Matchup scores finalized', { exact: true }).waitFor()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    if (overflow) throw new Error(`Timeline exceeds the ${name} viewport.`)
    if (errors.length) throw new Error(errors.join('\n'))
    await page.screenshot({ path: path.join(evidence, `timeline-${name}.png`), fullPage: true })
    await page.close()
    console.log(`PASS ${name} (${viewport.width}×${viewport.height}): recorded reasons, claims/trades filters, older activity, lineup/score rows, width, browser errors`)
}

const browser = await chromium.launch({ headless: true })
try {
    await checkTimeline(browser, 'mobile', { width: 375, height: 812 })
    await checkTimeline(browser, 'desktop', { width: 1280, height: 900 })
} finally {
    await browser.close()
}
