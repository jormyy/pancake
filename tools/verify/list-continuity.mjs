import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, webkit } from 'playwright'
import { requireLocal } from './run.mjs'
import { checkOfflineNotice } from './offline-notice.mjs'

const dir = path.resolve(process.argv[2])
const read = async file => JSON.parse(await readFile(path.join(dir, file), 'utf8'))
const run = await read('run.json')
assert.equal(run.dir, dir)
assert.equal(run.work, path.join(dir, 'work'))
assert.ok(run.readyAt && !run.cleanedAt)
requireLocal(run.url)
const fixture = await read('fixture.json')
const state = await read('work/tests/e2e-state.json')

// The verification free agent played one game in each season. Neither the read nor the result should move the sections below the grid.
async function seasonChange(page) {
  await page.goto(`${run.url}/player/${fixture.freePlayerId}`)
  const season = page.getByRole('combobox', { name: 'Season' })
  const rows = page.locator('[data-testid^="game-log-row-"]')
  const end = page.getByText('All games shown.', { exact: true })
  await end.waitFor()
  await page.evaluate(() => document.fonts.ready.then(() => true))
  assert.equal(await rows.count(), 1)
  const original = await rows.first().getAttribute('data-testid')
  const offsets = () => Promise.all(['News', 'League history'].map(name =>
    page.getByRole('button', { name, exact: true }).evaluate(node => node.getBoundingClientRect().top)))
  const before = await offsets()
  // WebKit can bypass Playwright routing once the PWA takes control. Hold the actual read at the page boundary.
  const release = await page.evaluateHandle(() => {
    const original = window.fetch
    const hold = Promise.withResolvers()
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href)
      if (url.pathname.endsWith('/rpc/view_player')) await hold.promise
      return original.call(window, input, init)
    }
    return () => {
      window.fetch = original
      hold.resolve()
    }
  })
  try {
    await season.selectOption(String(fixture.pastSeasonYear))
    await page.getByText('Loading recent games…', { exact: true }).waitFor()
    assert.equal(await rows.count(), 0, 'A pending season must not show the previous scores')
    assert.deepEqual(await offsets(), before, 'Loading a season displaced News and League history')
  } finally {
    await release.evaluate(resume => resume())
    await release.dispose()
  }
  await end.waitFor()
  assert.equal(await rows.count(), 1)
  assert.notEqual(await rows.first().getAttribute('data-testid'), original)
  assert.deepEqual(await offsets(), before, 'Changing between equal-length seasons moved the sections below the grid')
}

// Going offline must warn about pending changes without displacing the bid being edited.
async function waiverReconnect(page) {
  await page.goto(`${run.url}/players?section=waivers`)
  const bid = page.getByRole('textbox', { name: /^Bid for / }).first()
  await bid.waitFor()
  await page.evaluate(() => document.fonts.ready.then(() => true))
  const notice = page.getByText('Offline. Changes stay pending until you reconnect.', { exact: true })
  const position = () => bid.evaluate(node => ({ y: node.getBoundingClientRect().top, value: node.value }))
  const before = await position()
  assert.equal(before.value, '3')
  try {
    await page.context().setOffline(true)
    await notice.waitFor()
    assert.deepEqual(await position(), before, 'The offline notice moved the waiver bid')
  } finally {
    await page.context().setOffline(false)
  }
  await notice.waitFor({ state: 'hidden' })
  assert.deepEqual(await position(), before, 'Reconnecting moved the waiver bid')
}

async function checkLists(browser, width, height) {
  const mobile = width < 960
  const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile })
  const press = target => mobile ? target.tap() : target.click()
  try {
    await page.goto(`${run.url}/sign-in`)
    await page.waitForLoadState('networkidle')
    await page.getByPlaceholder('you@example.com').fill(state.users[0].email)
    await page.getByPlaceholder('Your password').fill(state.password)
    await press(page.getByRole('button', { name: 'Sign In', exact: true }))
    await page.getByText(fixture.proposerTeamName, { exact: true }).first().waitFor()
    await press(page.getByRole('navigation').getByRole('link', { name: /^League\b/ }).first())
    await press(page.getByRole('button', { name: /Open roster$/ }).filter({ hasText: fixture.recipientTeamName }))
    await page.waitForURL(url => url.pathname === '/team-roster' && url.searchParams.get('memberId') === fixture.otherMemberId)
    const players = page.getByRole('button', { name: /^Open E2E Player/ })
    await players.last().waitFor()
    const name = await players.last().getAttribute('aria-label')
    const target = page.getByRole('button', { name, exact: true })
    await target.scrollIntoViewIfNeeded()
    if (!mobile) await target.focus()
    const position = () => target.evaluate(node => {
      let list = node.parentElement
      while (list && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement
      return { top: list.scrollTop, y: node.getBoundingClientRect().top, focused: document.activeElement === node }
    })
    const before = await position()
    assert.ok(before.top > 0, 'The fixture must exercise a scrolled roster')
    if (mobile) await target.tap()
    else await page.keyboard.press('Enter')
    await page.getByLabel(name.slice('Open '.length), { exact: true }).waitFor()
    await press(page.getByRole('button', { name: 'Back', exact: true }))
    await target.waitFor()
    const after = await position()
    console.log(browser.browserType().name(), width, before, after)
    assert.ok(Math.abs(before.top - after.top) <= 1 && Math.abs(before.y - after.y) <= 1, 'Back lost the roster position')
    if (!mobile) assert.ok(after.focused, 'Back lost keyboard focus')
    await seasonChange(page)
    await waiverReconnect(page)
    const pair = new URLSearchParams({ section: 'compare', a: fixture.benchPlayerId, b: fixture.freePlayerId })
    await page.goto(`${run.url}/players?${pair}`)
    await checkOfflineNotice(page, page.getByRole('switch', { name: 'Separate periods' }), 'Offline. Stats may be out of date.')
  } finally { await page.close() }
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    for (const [width, height] of [[390, 844], [375, 812], [1366, 768], [1920, 1080]]) {
      await checkLists(browser, width, height)
    }
  } finally { await browser.close() }
}
