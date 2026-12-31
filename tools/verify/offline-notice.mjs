import assert from 'node:assert/strict'

const position = control => control.evaluate(node => {
  const { x, y, width, height } = node.getBoundingClientRect()
  return { x, y, reachable: node.contains(document.elementFromPoint(x + width / 2, y + height / 2)) }
})

// Losing the connection must not push a visible control away or put a notice over it.
export async function checkOfflineNotice(page, control, warning) {
  await control.waitFor()
  await page.evaluate(() => document.fonts.ready.then(() => true))
  const before = await position(control)
  assert.ok(before.reachable, 'Start with the control in view')
  const notice = page.getByText(warning, { exact: false })
  try {
    await page.context().setOffline(true)
    await notice.waitFor()
    assert.deepEqual(await position(control), before, `Offline: ${warning}`)
    const visible = await notice.evaluate(node => new Promise(resolve => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect()
        resolve(entry.intersectionRatio)
      })
      observer.observe(node)
    }))
    assert.ok(visible > 0.99, 'The offline warning must be readable')
  } finally {
    await page.context().setOffline(false)
  }
  await notice.waitFor({ state: 'hidden' })
  assert.deepEqual(await position(control), before, `Reconnected: ${warning}`)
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
}
