import assert from 'node:assert/strict'

const position = control => control.evaluate(node => {
  const { x, y, width, height } = node.getBoundingClientRect()
  return { x, y, reachable: node.contains(document.elementFromPoint(x + width / 2, y + height / 2)) }
})

// A center hit alone misses inputs clipped at the bottom of a short room.
const fullyVisible = control => control.evaluate(node => new Promise(resolve => {
  const observer = new IntersectionObserver(([entry]) => {
    observer.disconnect()
    resolve(entry.intersectionRatio > 0.99)
  })
  observer.observe(node)
}))

// Losing the connection must not push a visible control away or put a notice over it.
export async function checkOfflineNotice(page, control, warning, result) {
  await control.waitFor()
  await page.evaluate(() => document.fonts.ready.then(() => true))
  // A viewport change can resolve before the visual viewport's resize event updates the room.
  assert.ok(await fullyVisible(control), 'Start with an unclipped control')
  const before = await position(control)
  assert.ok(before.reachable, 'Start with the control in view')
  const notice = page.getByText(warning, { exact: false })
  try {
    await page.context().setOffline(true)
    await notice.waitFor()
    assert.deepEqual(await position(control), before, `Offline: ${warning}`)
    assert.ok(await fullyVisible(notice), 'The offline warning must be readable')
    if (result) {
      assert.ok(await fullyVisible(control), 'Offline Search is clipped')
      // The name's flex box can be clear at its center while a strip covers the actual letters.
      assert.ok(await fullyVisible(result.name) && await result.name.evaluate(node => {
        const text = document.createRange()
        text.selectNodeContents(node)
        const { x, y, width, height } = text.getBoundingClientRect()
        return node.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      }), 'Offline prospect is not readable')
      assert.ok(await fullyVisible(result.action), 'The results viewport clips the prospect action')
      const title = page.getByText(/^\d{4} Rookie Draft$/, { exact: true })
      assert.ok(await title.evaluate(node => node.scrollWidth <= node.clientWidth), 'The warning clips the draft title')
    }
  } finally {
    await page.context().setOffline(false)
  }
  await notice.waitFor({ state: 'hidden' })
  assert.deepEqual(await position(control), before, `Reconnected: ${warning}`)
}

// A single match cannot scroll past a warning that consumes its entire viewport.
export async function checkShortRoom(page) {
  const size = page.viewportSize()
  const search = page.getByLabel('Search prospects')
  const action = page.getByRole('button', { name: 'Add E2E Player001 to shortlist' })
  const result = { name: page.getByText('E2E Player001', { exact: true }), action }
  const add = action.and(page.locator(':enabled'))
  const second = page.getByRole('button', { name: 'Add E2E Player002 to shortlist' })
  try {
    await page.setViewportSize({ width: 844, height: 390 })
    await second.waitFor()
    await checkOfflineNotice(page, search, 'Offline. Showing last known availability.', {
      name: page.getByText('E2E Player002', { exact: true }), action: second,
    })
    await add.waitFor()
    await search.fill('Player001')
    await second.waitFor({ state: 'hidden' })
    for (const [width, height] of [[320, 568], [844, 390], [1366, 450]]) {
      await page.setViewportSize({ width, height })
      await add.waitFor()
      await checkOfflineNotice(page, search, 'Offline. Showing last known availability.', result)
      await add.waitFor()
      assert.equal(await search.inputValue(), 'Player001')
    }
  } finally {
    await page.setViewportSize(size)
    await search.clear()
  }
}

// No drop choice may show, or take a tap, in the gap between the pinned actions and the end of the sheet.
async function checkPinnedActions(page, action) {
  const size = page.viewportSize()
  try {
    // Short enough that even a small roster scrolls beneath the actions.
    await page.setViewportSize({ width: size.width, height: 480 })
    const { beneath, reachable } = await action.evaluate(node => {
      let sheet = node.parentElement
      while (getComputedStyle(sheet).overflowY !== 'auto') sheet = sheet.parentElement
      const choices = [...sheet.querySelectorAll('[role="checkbox"]')]
      const beneath = new Set()
      const reachable = new Set()
      const start = sheet.scrollTop
      for (let top = 0; top <= sheet.scrollHeight - sheet.clientHeight; top += 8) {
        sheet.scrollTop = top
        const { x, width, bottom } = node.getBoundingClientRect()
        const end = sheet.getBoundingClientRect().bottom
        for (const choice of choices) {
          const box = choice.getBoundingClientRect()
          if (box.top < end && box.bottom > bottom) beneath.add(choice.ariaLabel)
        }
        for (let y = Math.ceil(bottom); y < end; y++) {
          const choice = document.elementFromPoint(x + width / 2, y)?.closest('[role="checkbox"]')
          if (choice) reachable.add(choice.ariaLabel)
        }
      }
      sheet.scrollTop = start
      return { beneath: [...beneath], reachable: [...reachable] }
    })
    assert.ok(beneath.length, 'No choice scrolled beneath the actions')
    assert.deepEqual(reachable, [], 'The list shows under the pinned actions')
  } finally {
    await page.setViewportSize(size)
  }
}

// The first pick remains selected, but cannot be submitted until its turn has been checked again.
export async function checkPickConfirmation(page, player) {
  const sheet = page.getByRole('dialog', { name: `Draft ${player}` })
  const pick = sheet.getByText(/^Pick 1\b/)
  const confirm = sheet.getByRole('button', { name: `Confirm drafting ${player}` })
  const cancel = sheet.getByRole('button', { name: 'Cancel this pick' })
  const controls = () => Promise.all([pick, confirm, cancel].map(position))
  const before = await controls()
  assert.ok(before.every(control => control.reachable))
  assert.ok(await confirm.isEnabled())
  try {
    await page.context().setOffline(true)
    const warning = sheet.getByText('Reconnect to check this pick.', { exact: false })
    await warning.waitFor()
    assert.deepEqual(await controls(), before, 'The warning displaced the pick or its actions')
    assert.ok((await position(warning)).reachable)
    assert.ok(await confirm.isDisabled())
    assert.ok(await cancel.isEnabled())
  } finally {
    await page.context().setOffline(false)
  }
  await confirm.and(page.locator(':enabled')).waitFor()
  assert.deepEqual(await controls(), before, 'Rechecking the pick displaced its actions')
  await checkPinnedActions(page, cancel)
}
