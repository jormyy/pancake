import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { webkit } from 'playwright'
import { expect } from 'playwright/test'
import { requireLocal } from './run.mjs'

const tools = ['Picks', 'Draft', 'History', 'Activity', 'Settings']
const control = (page, name, role = 'button') => page.getByRole(role, { name, exact: true })
const row = page => control(page, 'League tools', 'group')
const standings = page => page.locator('#league-standings-results[role="list"]')
const scroller = list => list.evaluateHandle(node => {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowY === 'auto') return parent
  }
  throw new Error('Missing standings scroller')
})

// The phone entry must work without Playwright scrolling an offscreen More button into view.
export async function openLeagueTool({ page, touch, width }, name) {
  const phone = width < 560
  const target = control(page, name)
  await target.waitFor()
  if (phone) {
    assert.equal(await row(page).getByRole('button', { name, exact: true }).count(), 1, `${name} must be in League tools`)
    const box = await target.boundingBox()
    assert.ok(box && box.height >= 44 && box.width >= 44, `${name} target is too small`)
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    assert.ok(await target.evaluate((button, point) => button.contains(document.elementFromPoint(...point)), [x, y]), `${name} is covered`)
    await page.touchscreen.tap(x, y)
  } else if (touch) await target.tap()
  else await target.click()
  await control(page, `${name} league section`, 'tabpanel').waitFor()
  if (phone) {
    const back = control(page, 'League sections')
    await expect(back).toBeFocused()
    await expect(back).toHaveAccessibleDescription(`Viewing ${name}.`)
  }
}

async function checkPhone(page) {
  const group = row(page)
  assert.deepEqual(await group.getByRole('button').allTextContents(), tools)
  assert.equal(await control(page, 'More', 'heading').count(), 0)
  const geometry = await group.getByRole('button').evaluateAll(buttons => buttons.map(button => {
    const { x, y, width, height } = button.getBoundingClientRect()
    return { name: button.textContent, x, y, width, height, clipped: button.scrollWidth > button.clientWidth || button.scrollHeight > button.clientHeight }
  }))
  const width = page.viewportSize().width
  assert.equal(geometry[0].x, 12)
  assert.equal(geometry.at(-1).x + geometry.at(-1).width, width - 12)
  assert.ok(geometry.every(box => box.y === geometry[0].y && box.height === 44 && box.width >= 44 && !box.clipped))
  // The phone shortcuts use the Rankings pill spacing but stay separate actions, not a tablist.
  for (const [index, box] of geometry.entries()) {
    if (index) assert.equal(box.x - geometry[index - 1].x - geometry[index - 1].width, 6, `Gap before ${box.name}`)
  }
  const header = await page.getByTestId('page-header-standard').filter({ has: control(page, 'League sections', 'tablist') }).boundingBox()
  assert.equal(geometry[0].y - header.y - header.height, 8)
  assert.ok(geometry[0].y + 44 <= (await standings(page).boundingBox()).y)
  return geometry
}

// The compact Schedule uses the same touch height as Standings, with the rule outside the link.
async function checkSchedule(page, activate, opponentName) {
  await activate(control(page, 'Schedule', 'tab'))
  const list = control(page, 'Your season schedule', 'list')
  const currentWeek = list.getByRole('listitem', { name: /current week/ })
  const current = currentWeek.getByRole('button')
  await expect(current).toBeInViewport({ ratio: 1 })
  const header = await page.getByText('Opponent', { exact: true }).boundingBox()
  const opponent = await current.getByText(opponentName, { exact: true }).boundingBox()
  const link = await current.boundingBox()
  const week = await currentWeek.boundingBox()
  assert.equal(opponent.x, header.x, 'Opponent must start under its heading')
  assert.equal(opponent.y + opponent.height / 2, link.y + link.height / 2, 'Opponent must be centered in the link')
  assert.equal(link.height, 44)
  assert.equal(week.height, link.height + 1)
}

async function walk(dir) {
  const json = async file => JSON.parse(await readFile(file, 'utf8'))
  const run = await json(path.join(dir, 'run.json'))
  assert.equal(run.dir, dir)
  assert.ok(run.readyAt && !run.cleanedAt)
  requireLocal(run.url)
  const state = await json(path.join(run.work, 'tests/e2e-state.json'))
  const fixture = await json(path.join(dir, 'fixture.json'))
  const browser = await webkit.launch()
  const results = []
  try {
    for (const [index, role] of ['commissioner', 'manager'].entries()) {
      for (const [width, height] of [[375, 812], [390, 844], [1440, 1000]]) {
        const touch = width < 960
        const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch })
        const page = await context.newPage()
        const activate = target => touch ? target.tap() : target.click()
        await page.goto(`${run.url}/sign-in`)
        await page.waitForLoadState('networkidle')
        await page.getByPlaceholder('you@example.com').fill(state.users[index].email)
        await page.getByPlaceholder('Your password').fill(state.password)
        await control(page, 'Sign In').click()
        await page.waitForURL(`${run.url}/`)
        await page.getByText(`E2E Team ${index + 1}`, { exact: true }).first().waitFor()
        await activate(control(page, 'League', 'link'))
        const list = standings(page)
        await list.waitFor()
        const teams = await list.getByRole('listitem').count()
        assert.ok([10, 20].includes(teams))
        const receipt = { role, width, teams, opened: [] }
        if (touch) receipt.geometry = await checkPhone(page)
        else {
          await control(page, 'More', 'heading').waitFor()
          assert.equal(await row(page).count(), 0)
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
        await page.screenshot({ path: path.join(dir, `league-${teams}-${role}-${width}.png`) })
        for (const name of tools) {
          await openLeagueTool({ page, touch, width }, name)
          if (name === 'History') await control(page, 'Winners', 'group').waitFor()
          if (name === 'Settings') {
            await control(page, 'Open playoff bracket').waitFor()
            assert.equal(await control(page, 'Open commissioner settings').count(), index === 0 ? 1 : 0)
          }
          await activate(control(page, 'League sections'))
          await list.waitFor()
          if (touch) assert.ok(await control(page, name).evaluate(button => button === document.activeElement), `Back did not focus ${name}`)
          receipt.opened.push(name)
        }
        if (touch && teams === 20) {
          const points = page.getByRole('button', { name: /^Sort standings by points for/ })
          await points.tap()
          await points.tap()
          await points.press('End')
          const bottom = await scroller(list)
          await page.waitForFunction(node => node.scrollTop > 0 && node.scrollTop === node.scrollHeight - node.clientHeight, bottom)
          receipt.offset = await bottom.evaluate(node => node.scrollTop)
          await openLeagueTool({ page, touch, width }, 'Picks')
          await activate(control(page, 'League sections'))
          await list.waitFor()
          assert.match(await list.getAttribute('aria-label'), /sorted by points for ascending/)
          assert.equal(await (await scroller(list)).evaluate(node => node.scrollTop), receipt.offset)
        }
        await checkSchedule(page, activate, index === 0 ? fixture.recipientTeamName : fixture.proposerTeamName)

        // The compact playoff rule separates the two seeded semifinals without taking space from either target.
        await activate(control(page, 'Playoffs', 'tab'))
        const round = control(page, 'Semifinals matchups', 'list')
        const games = round.getByRole('button')
        await expect(games).toHaveCount(2)
        const [listBox, first, second] = await Promise.all([round.boundingBox(), games.first().boundingBox(), games.last().boundingBox()])
        assert.equal(first.y, listBox.y)
        assert.equal(first.height, 44)
        assert.equal(second.y - first.y - first.height, 1)
        assert.equal(second.height, 44)
        assert.equal(second.y + second.height, listBox.y + listBox.height)
        await games.first().focus()
        await page.keyboard.press('Tab')
        await expect(games.last()).toBeFocused()
        await page.keyboard.press('Enter')
        await page.getByTestId('other-matchup-page').getByTestId('matchup-score-card').waitFor()
        await control(page, 'Back').press('Enter')
        await expect(games.last()).toBeFocused()
        results.push(receipt)
        console.log(JSON.stringify(receipt))
        await context.close()
      }
    }
    await writeFile(path.join(dir, `league-tools-${results[0].teams}.json`), JSON.stringify(results, null, 2))
  } finally { await browser.close() }
}

if (import.meta.main) await walk(path.resolve(process.argv[2]))
