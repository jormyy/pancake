import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { webkit } from 'playwright'
import { expect } from 'playwright/test'
import { requireLocal } from './run.mjs'

// Recent results should fit a drop beside the claim without sacrificing either profile target.
const dir = path.resolve(process.argv[2])
const json = async file => JSON.parse(await readFile(file, 'utf8'))
const run = await json(path.join(dir, 'run.json'))
assert.equal(run.dir, dir)
assert.ok(run.readyAt && !run.cleanedAt)
requireLocal(run.url)
const state = await json(path.join(run.work, 'tests/e2e-state.json'))
const { claims, droppedPlayer } = await json(path.join(dir, 'usability-fixture.json'))
const claimed = claims.find(claim => claim.status === 'succeeded')
const solo = claims.find(claim => claim.status === 'failed_priority')
const browser = await webkit.launch()
try {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })
  const control = (name, role = 'button') => page.getByRole(role, { name, exact: true })
  const profile = player => control(`View ${player.playerName} stats`)
  await page.goto(`${run.url}/sign-in`)
  await page.waitForLoadState('networkidle')
  await page.getByPlaceholder('you@example.com').fill(state.users[0].email)
  await page.getByPlaceholder('Your password').fill(state.password)
  await control('Sign In').click()
  await page.getByText('E2E Team 1', { exact: true }).first().waitFor()
  await control('Players', 'link').tap()
  await control('Waivers', 'tab').tap()
  await expect(profile(claimed)).toContainText(`Succeeded · ${claimed.expectedResultDate}`)
  await expect(profile(solo)).toContainText(`Failed: outbid · ${solo.expectedResultDate}`)
  await expect(profile(droppedPlayer)).toContainText('Drop')
  await profile(claimed).scrollIntoViewIfNeeded()
  const [left, right, full] = await Promise.all([claimed, droppedPlayer, solo].map(player => profile(player).boundingBox()))
  for (const box of [left, right]) assert.ok(box.width >= 44 && box.height >= 44)
  assert.ok(left.x + left.width <= right.x && right.y >= left.y && right.y + right.height <= left.y + left.height,
    'The drop profile must sit to the right, within the claimed profile’s height')
  assert.equal(full.x + full.width, right.x + right.width, 'A claim without a drop must use the full row')
  for (const player of [claimed, droppedPlayer]) {
    const target = profile(player)
    const { y } = await target.boundingBox()
    if (player === claimed) await target.tap()
    else {
      await profile(claimed).focus()
      await page.keyboard.press('Tab')
      await expect(target).toBeFocused()
      await page.keyboard.press('Enter')
    }
    await page.waitForURL(url => url.pathname === `/player/${player.playerId}`)
    await page.getByLabel(player.playerName, { exact: true }).waitFor()
    await control('Back').tap()
    await expect(control('Waivers', 'tab')).toHaveAttribute('aria-selected', 'true')
    await expect(target).toBeInViewport()
    assert.equal((await target.boundingBox()).y, y, 'Back should keep this result in place')
    if (player === droppedPlayer) await expect(target).toBeFocused()
  }
} finally {
  await browser.close()
}
