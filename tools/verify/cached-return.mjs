import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'
import { requireLocal } from './run.mjs'

const dir = path.resolve(process.argv[2])
const read = async file => JSON.parse(await readFile(path.join(dir, file), 'utf8'))
const run = await read('run.json')
assert.equal(run.dir, dir)
assert.equal(run.work, path.join(dir, 'work'))
assert.ok(run.readyAt && !run.cleanedAt)
requireLocal(run.url)
const fixture = await read('fixture.json')
const state = await read('work/tests/e2e-state.json')
const free = Object.keys(fixture.playerIdsByName).find(name => fixture.playerIdsByName[name] === fixture.freePlayerId)
assert.ok(free)

// Cached rows can already be mounted behind another panel, or visible but disabled during revalidation.
async function measure(trigger, press, label, value) {
  const result = await trigger.evaluateHandle((button, expected) => {
    const selector = `[aria-label="${CSS.escape(expected.label)}"]`
    const visible = node => !node.closest('[inert], [aria-hidden=true]') && node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    const usable = () => Array.from(document.querySelectorAll(selector)).some(node => {
      if (node.matches(':disabled, [readonly]')) return false
      if (expected.value !== undefined && node.value !== expected.value) return false
      // Browse marks its populated list busy during a background check even when Claim is actionable.
      if (!visible(node) || node.closest('[aria-disabled=true], [data-testid="compare-picker-list"][aria-busy=true]')) return false
      if (Array.from(document.querySelectorAll('[role=progressbar]:not([aria-valuenow]), [class*="skeleton" i]')).some(visible)) return false
      const box = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    })
    if (usable()) throw new Error('Return target already available before the press')
    const sample = { frames: 0, misses: 0 }
    button.addEventListener('pointerup', event => {
      if (!event.isTrusted) return
      function frame() {
        const elapsed = performance.now() - event.timeStamp
        sample.frames++
        if (sample.frames === 1) sample.firstMs = Math.round(elapsed * 10) / 10
        if (!usable()) {
          sample.misses++
          sample.firstMiss ??= sample.frames
        }
        // Cover the deferred version check as well as the first frame, without delaying the input.
        if (elapsed < 400 || sample.frames < 2) requestAnimationFrame(frame)
        else sample.done = true
      }
      requestAnimationFrame(frame)
    }, { capture: true, once: true })
    return sample
  }, { label, value })
  await press(trigger)
  await trigger.page().waitForFunction(sample => sample.done, result, { timeout: 5000 })
  const sample = await result.jsonValue()
  await result.dispose()
  console.log(label, { ...sample, overBudget: sample.firstMs > 16.7 })
  assert.equal(sample.misses, 0, `${label} unavailable on frame ${sample.firstMiss} of ${sample.frames}`)
}

async function check(browser, width, height) {
  const mobile = width < 960
  const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile })
  const press = target => mobile ? target.tap() : target.click()
  const control = (role, name) => page.getByRole(role, { name, exact: true })
  const players = control('link', 'Players')
  const browse = control('tab', 'Show player search')
  const waivers = control('tab', 'Waivers')
  const compare = control('tab', 'Compare players')
  const claim = `Claim ${free}`
  const choice = `Compare ${free}`
  try {
    console.log(`${width}×${height}`)
    await page.goto(`${run.url}/sign-in`)
    await page.waitForLoadState('networkidle')
    await page.getByPlaceholder('you@example.com').fill(state.users[0].email)
    await page.getByPlaceholder('Your password').fill(state.password)
    await press(control('button', 'Sign In'))
    await page.getByText(fixture.proposerTeamName, { exact: true }).first().waitFor()
    await press(players)
    await page.getByRole('button', { name: claim, exact: true, disabled: false }).waitFor()
    await press(waivers)
    const bid = page.getByRole('textbox', { name: /^Bid for /, disabled: false }).first()
    await bid.waitFor()
    assert.equal(await bid.inputValue(), '3')
    const bidLabel = await bid.getAttribute('aria-label')
    assert.ok(bidLabel)
    await measure(browse, press, claim)
    await measure(waivers, press, bidLabel, '3')
    await press(compare)
    await page.getByRole('button', { name: choice, exact: true, disabled: false }).waitFor()
    await press(browse)
    await control('button', claim).waitFor()
    await measure(compare, press, choice)
  } finally { await page.close() }
}

const browser = await chromium.launch()
try {
  for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]]) await check(browser, width, height)
} finally { await browser.close() }
