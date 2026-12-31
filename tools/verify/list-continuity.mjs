import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, webkit } from 'playwright'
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

// A player profile unmounts the team roster. Back must return to the same player, not just the same team.
async function rosterReturn(browser, width, height) {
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
  } finally { await page.close() }
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    for (const [width, height] of [[390, 844], [375, 812], [1366, 768], [1920, 1080]]) {
      await rosterReturn(browser, width, height)
    }
  } finally { await browser.close() }
}
