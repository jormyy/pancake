// Run against a seeded local stack (tools/verify/launch.sh): node tests/ui/feedback-placement.mjs <run directory>
// A message lies over the screen for its real lifetime. These checks hold what it must not do while it is there.
// Every failed check is listed, not only the first.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, webkit } from 'playwright'
import { requireLocal } from '../../tools/verify/run.mjs'
import { waitForWebAuthForm } from '../e2e/web-targets-browser.mjs'

const dir = path.resolve(process.argv[2])
const read = async file => JSON.parse(await readFile(path.join(dir, file), 'utf8'))
const run = await read('run.json')
assert.equal(run.dir, dir)
assert.equal(run.work, path.join(dir, 'work'))
assert.ok(run.readyAt && !run.cleanedAt)
requireLocal(run.url)
const state = await read('work/tests/e2e-state.json')
const LONG = 'This player is locked because their game has already started. Try the move again after the game ends.'
const failures = []

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) await journey(browser, engine.name(), size)
  } finally { await browser.close() }
}
assert.deepEqual(failures, [])
console.log('One message at a time, nothing moved and no press went through it, in Chromium and WebKit at 320 and 390 px')

async function journey(browser, engine, size) {
  const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: true, serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const button = name => page.getByRole('button', { name, exact: true })
  const dismiss = button('Dismiss')
  const discard = button('Discard saved action')
  const toggle = page.getByRole('switch', { name: 'All trades notifications' })
  let step = 'sign in'
  const check = (ok, what) => { if (!ok) failures.push(`${engine} ${size.width} ${step}: ${what}`) }
  // A failed save is held here until its message is wanted. Its own retries are then answered at once.
  let released = false
  let held
  let answer = route => route.abort()
  try {
    await page.goto(`${run.url}/sign-in`)
    await waitForWebAuthForm(page, 'Your password')
    await page.getByPlaceholder('you@example.com').fill(state.users[0].email)
    await page.getByPlaceholder('Your password').fill(state.password)
    await button('Sign In').tap()
    await openSettings()
    await page.route('**/rest/v1/rpc/save_client_settings_atomic*', route => released ? answer(route) : void (held = route))

    step = 'three failed saves'
    await fail()
    await release()
    await gone()
    const resting = await boxes()
    for (let i = 0; i < 3; i++) {
      await fail()
      await release()
    }
    await one()
    check(await boxes() === resting, 'a message moved the screen')
    await usable()

    step = 'press on a message and just after it'
    const spot = await center(dismiss.first())
    const url = page.url()
    await page.touchscreen.tap(spot.x - 120, spot.y)
    check(page.url() === url && await dismiss.count() === 1, 'a press on the message went through it')
    await page.touchscreen.tap(spot.x, spot.y)
    const closed = Date.now()
    await page.waitForTimeout(220)
    check(await onMessage(spot), 'a press just after Dismiss reaches what was under the message')
    await page.waitForFunction(([x, y]) => !document.elementFromPoint(x, y)?.closest('[role="alert"]'), [spot.x, spot.y])
    check(Date.now() - closed < 1500, `the place under Dismiss stayed blocked for ${Date.now() - closed} ms`)

    step = 'over a filter sheet'
    await gone()
    // The sheet gains a field when the players' data arrives, so the data is loaded before anything is measured.
    await players()
    const first = await openFilters()
    await page.keyboard.press('Escape')
    await first.waitFor({ state: 'hidden' })
    await openSettings()
    await fail()
    await release()
    await players()
    const sheet = await openFilters()
    await closesWithoutMoving()
    check(await sheet.isVisible(), 'Dismiss closed the sheet')
    await page.keyboard.press('Escape')
    await sheet.waitFor({ state: 'hidden' })

    step = 'over a confirm dialog'
    await gone()
    await openSettings()
    await fail()
    await release()
    await players()
    await page.getByRole('tab', { name: 'Waivers', exact: true }).tap()
    await page.getByRole('button', { name: /^Cancel\b/ }).first().tap()
    const question = page.getByRole('dialog', { name: /^Cancel claim/ })
    await question.waitFor()
    await page.waitForTimeout(700)
    await closesWithoutMoving()
    check(await question.isVisible(), 'Dismiss answered the question')
    await page.keyboard.press('Escape')
    await question.waitFor({ state: 'hidden' })

    step = 'full-screen dialog'
    await gone()
    await openSettings()
    await fail()
    await release()
    await page.evaluate(() => {
      const full = document.createElement('div')
      full.id = 'full-screen-probe'
      full.setAttribute('aria-modal', 'true')
      full.style.cssText = 'position:fixed;inset:0'
      document.body.append(full)
    })
    await closes()
    await page.evaluate(() => document.getElementById('full-screen-probe').remove())

    step = 'long server error'
    await gone()
    answer = route => route.fulfill({ status: 400, json: { code: 'P0001', message: LONG } })
    await fail()
    await release()
    check((await page.getByRole('alert').filter({ has: dismiss }).innerText()).includes(LONG), 'the long error is not all in an alert')
    const text = await dismiss.evaluate(close => {
      const body = close.parentElement.querySelector('div')
      return { width: body.clientWidth, cut: body.scrollHeight - body.clientHeight }
    })
    check(text.width >= 150 && text.cut <= 1, `the text box is ${text.width} px wide with ${text.cut} px cut off`)
  } catch (error) {
    failures.push(`${engine} ${size.width} ${step}: ${error.message.split('\n')[0]}`)
  } finally { await context.close() }

  async function openSettings() {
    await button('Open menu').tap()
    await button('Profile').tap()
    await button('Notification settings').tap()
    await toggle.waitFor()
  }
  async function players() {
    await page.getByRole('link', { name: 'Players', exact: true }).tap()
    await page.getByRole('tab', { name: 'Waivers', exact: true }).waitFor()
  }
  async function openFilters() {
    await button('Show filters').tap()
    const sheet = page.getByRole('dialog', { name: 'Filters' })
    await sheet.getByText('Draft Age', { exact: true }).first().waitFor()
    await page.waitForTimeout(400)
    return sheet
  }
  async function fail() {
    // A saved action that already failed holds back the next save, so it is discarded first.
    if (await discard.isVisible()) { await discard.tap(); await discard.waitFor({ state: 'hidden' }) }
    held = undefined
    released = false
    await toggle.tap()
    for (let waited = 0; !held; waited += 50) {
      assert.ok(waited < 10_000, 'the toggle sent no save')
      await page.waitForTimeout(50)
    }
  }
  async function release() {
    released = true
    await answer(held)
    await dismiss.first().waitFor()
    await page.waitForTimeout(700)
  }
  async function gone() { await dismiss.first().waitFor({ state: 'detached' }) }
  async function one() { check(await dismiss.count() === 1, `${await dismiss.count()} messages are on screen`) }
  async function boxes() {
    const targets = await page.locator('[role="navigation"] a:visible, [role="tab"]:visible, [role="dialog"] button:visible, button[aria-label="Open menu"]:visible').all()
    return JSON.stringify(await Promise.all(targets.map(target => target.boundingBox())))
  }
  // The screen stands the same with the message over it and without.
  async function closesWithoutMoving() {
    await one()
    await usable()
    const during = await boxes()
    await closes()
    check(await boxes() === during, 'the message had moved the dialog or the screen')
  }
  async function center(target) {
    const box = await target.boundingBox()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  async function onMessage({ x, y }) {
    return page.evaluate(([px, py]) => Boolean(document.elementFromPoint(px, py)?.closest('[role="alert"], [role="status"]')), [x, y])
  }
  async function usable() {
    const box = await dismiss.first().boundingBox()
    check(box.width >= 44 && box.height >= 44, `Dismiss is ${box.width} by ${box.height} px`)
    check(await dismiss.first().evaluate(node => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return [[4, 4], [width - 4, 4], [4, height - 4], [width - 4, height - 4]]
        .every(([dx, dy]) => node.contains(document.elementFromPoint(x + dx, y + dy)))
    }), 'Dismiss is partly covered')
  }
  // Playwright's ordinary tap waits for an obstruction to expire, hiding a missed press.
  async function closes() {
    const spot = await center(dismiss.first())
    await page.touchscreen.tap(spot.x, spot.y)
    await page.waitForTimeout(800)
    check(await dismiss.count() === 0, 'a press on Dismiss did not close the message')
  }
}
