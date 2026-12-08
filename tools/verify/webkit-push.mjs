#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { webkit } from 'playwright'
import { requireLocal } from './run.mjs'
import { installPushEmulation } from './webkit-push-emulation.mjs'

const dir = path.resolve(process.argv[2] ?? '')
assert.ok(process.argv[2], 'Usage: node tools/verify/webkit-push.mjs EVIDENCE')
const run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
assert.equal(run.dir, dir)
assert.ok(run.readyAt, 'Wait for launch readiness before driving')
assert.ok(!run.cleanedAt, 'Run cleanup has already completed')
requireLocal(run.url)
const env = JSON.parse(await readFile(path.join(dir, 'local-env.json'), 'utf8'))
const state = JSON.parse(await readFile(path.join(run.work, 'tests/e2e-state.json'), 'utf8'))
assert.ok(state.users[0] && state.users[1] && state.password, 'The seed must supply two managers and a password')
const user0 = state.users[0]
const user1 = state.users[1]
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const q = value => `'${String(value).replaceAll("'", "''")}'`
const safeFailure = error => String(error?.message ?? error)
  .replace(/(?:postgres(?:ql)?|https?):\/\/[^\s"'<>]+/gi, '<redacted-url>')
  .replace(/[A-Za-z0-9_-]{32,}/g, '<redacted-value>')
  .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '<redacted-email>')
const sql = statement => execFileSync('psql', [env.SUPABASE_DB_URL, '-XqAt', '-v', 'ON_ERROR_STOP=1', '-c', statement], { encoding: 'utf8' }).trim()
const subscriptionRows = userIds => JSON.parse(sql(`SELECT coalesce(json_agg(json_build_object('userId', user_id, 'host', split_part(endpoint, '/', 3))), '[]') FROM public.web_push_subscriptions WHERE user_id IN (${userIds.map(q).join(',')});`))
const waitFor = async (read, check, label, timeout = 30000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await read()
    if (check(value)) return value
    await pause(300)
  }
  throw new Error(`Timed out waiting for ${label}`)
}
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const receipt = {
  version: 1,
  runId: run.id,
  checkedAt: new Date().toISOString(),
  viewport: { width: 390, height: 844 },
  engine: 'Playwright WebKit',
  emulated: [
    'iPhone user agent and standalone Home Screen display mode',
    'Notification permission answers and their persistence across reloads',
    'PushManager subscription objects, their keys, and their persistence across reloads',
  ],
  real: [
    'Pancake app UI and its authenticated API calls',
    'local Supabase database rows',
    'sign-in, sign-out, and account switch through the visible forms',
  ],
  limits: 'WebKit has no push service, so this proves enrollment, honest status, recovery, and routing. It does not prove iOS delivery. Desktop Chrome delivery is proved by tools/verify/push.mjs.',
  screenshots: {},
  cases: {},
  passed: false,
}

const browser = await webkit.launch({ headless: process.env.HEADED ? false : true })
const contexts = []
async function device(label, config) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
    userAgent: IPHONE_UA,
    locale: 'en-US',
  })
  await context.addInitScript(installPushEmulation, { standalone: true, permission: 'default', requestPermission: 'granted', failSubscribe: false, ...config })
  contexts.push(context)
  const page = await context.newPage()
  page.setDefaultTimeout(20000)
  return { label, context, page }
}
const bodyText = page => page.locator('body').innerText()
const waitForText = (page, needle, label, timeout = 30000) => waitFor(
  () => bodyText(page).catch(() => ''),
  text => text.includes(needle),
  label,
  timeout,
)
const assertNoOn = async page => {
  assert.equal((await bodyText(page)).includes('Push notifications are on.'), false, 'An unavailable device must never show On')
}
async function signIn(page, index) {
  const user = state.users[index]
  await page.goto(`${run.url}/sign-in`)
  await page.waitForLoadState('networkidle')
  await page.getByPlaceholder('you@example.com').filter({ visible: true }).fill(user.email)
  await page.getByPlaceholder('Your password').filter({ visible: true }).fill(state.password)
  await page.getByRole('button', { name: 'Sign In', exact: true }).filter({ visible: true }).click()
  await page.waitForURL(url => !url.pathname.includes('sign-in'), { timeout: 30000, waitUntil: 'commit' })
  await page.getByText(user.teamName, { exact: true }).first().waitFor({ state: 'visible', timeout: 30000 })
}
async function openNotifications(page) {
  await page.goto(`${run.url}/profile`)
  await page.getByText('Notification settings', { exact: true }).filter({ visible: true }).click()
  await page.getByText('This device', { exact: true }).filter({ visible: true }).waitFor({ state: 'visible' })
}
async function tapTurnOn(page) {
  await page.getByRole('button', { name: 'Turn on', exact: true }).filter({ visible: true }).tap()
}
async function openAndExpectOn(page) {
  await openNotifications(page)
  await waitForText(page, 'Push notifications are on.', 'a confirmed On state')
}
const browserSubscriptionHost = page => page.evaluate(async () => {
  const registration = await navigator.serviceWorker.getRegistration()
  const subscription = registration ? await registration.pushManager.getSubscription() : null
  return subscription ? new URL(subscription.endpoint).host : null
})
async function captureState(page, key, file, text) {
  const state = page.getByText(text, { exact: false }).filter({ visible: true }).first()
  await state.scrollIntoViewIfNeeded()
  const box = await state.boundingBox()
  assert.ok(box && box.y >= 0 && box.y + box.height <= 844, 'The device state must be inside the 390x844 capture')
  await page.screenshot({ path: path.join(dir, file), fullPage: false })
  receipt.screenshots[key] = file
}

try {
  sql(`DELETE FROM public.web_push_subscriptions WHERE user_id IN (${q(user0.id)}, ${q(user1.id)});`)
  const initial = subscriptionRows([user0.id, user1.id])
  assert.equal(initial.length, 0, 'Start from a stack with no seeded push registrations')

  const main = await device('main')
  await signIn(main.page, 0)
  await openNotifications(main.page)
  await main.page.getByRole('button', { name: 'Turn on', exact: true }).filter({ visible: true }).waitFor({ state: 'visible' })
  await assertNoOn(main.page)
  await tapTurnOn(main.page)
  await waitForText(main.page, 'Push notifications are on.', 'consent and a server-confirmed On state')
  await captureState(main.page, 'confirmedOn', 'webkit-push-confirmed-on.png', 'Push notifications are on.')
  const enrolled = await waitFor(() => subscriptionRows([user0.id]), rows => rows.length === 1, 'the stored device registration')
  assert.ok(enrolled.every(row => /\.push\.apple\.com$/.test(row.host)), 'The stored endpoint must be an Apple push host')
  assert.equal(await browserSubscriptionHost(main.page), enrolled[0].host, 'The browser must still hold the confirmed subscription')
  receipt.cases.consentToConfirmedOn = { storedRows: enrolled.length, pushHost: true, browserHeld: true }

  await main.page.reload()
  await openAndExpectOn(main.page)
  assert.equal((await subscriptionRows([user0.id])).length, 1, 'Reload must not duplicate the device registration')
  receipt.cases.reloadStaysOn = { storedRows: 1, browserHeld: true }

  sql(`DELETE FROM public.web_push_subscriptions WHERE user_id=${q(user0.id)};`)
  assert.equal((await subscriptionRows([user0.id])).length, 0, 'The recovery probe must remove the stored row')
  await main.page.reload()
  await openAndExpectOn(main.page)
  const recovered = await waitFor(() => subscriptionRows([user0.id]), rows => rows.length === 1, 'silent re-registration after server loss')
  assert.ok(recovered.every(row => /\.push\.apple\.com$/.test(row.host)))
  receipt.cases.serverLossRecovered = { storedRows: 1, pushHost: true, silent: true }

  const denied = await device('denied', { permission: 'denied', requestPermission: 'denied' })
  await signIn(denied.page, 1)
  await openNotifications(denied.page)
  await waitForText(denied.page, 'Settings > Notifications > Pancake', 'the iPhone denial next step')
  await assertNoOn(denied.page)
  assert.equal(await denied.page.getByRole('button', { name: 'Turn off', exact: true }).count(), 0)
  await captureState(denied.page, 'denied', 'webkit-push-denied.png', 'Settings > Notifications > Pancake')
  receipt.cases.denied = { nextStep: true, on: false }

  const dismissed = await device('dismissed', { requestPermission: 'default' })
  await signIn(dismissed.page, 1)
  await openNotifications(dismissed.page)
  await tapTurnOn(dismissed.page)
  await waitForText(dismissed.page, 'Tap Turn on to try again.', 'the dismissed prompt next step')
  await assertNoOn(dismissed.page)
  assert.equal(await dismissed.page.getByRole('button', { name: 'Turn on', exact: true }).filter({ visible: true }).count(), 1)
  await captureState(dismissed.page, 'dismissed', 'webkit-push-dismissed.png', 'Tap Turn on to try again.')
  receipt.cases.dismissed = { nextStep: true, retry: true, on: false }

  const failing = await device('failing', { failSubscribe: true })
  await signIn(failing.page, 1)
  await openNotifications(failing.page)
  await tapTurnOn(failing.page)
  await waitForText(failing.page, 'Notifications were not turned on.', 'the inline registration failure')
  await failing.page.getByRole('button', { name: 'Retry', exact: true }).filter({ visible: true }).waitFor({ state: 'visible' })
  await assertNoOn(failing.page)
  await captureState(failing.page, 'registrationFailure', 'webkit-push-registration-failure.png', 'Notifications were not turned on.')
  receipt.cases.registrationFailure = { inline: true, retry: true, on: false }

  const notInstalled = await device('browser-tab', { standalone: false, permission: 'granted' })
  await signIn(notInstalled.page, 1)
  await openNotifications(notInstalled.page)
  await waitForText(notInstalled.page, 'Add to Home Screen', 'the iPhone install next step')
  await assertNoOn(notInstalled.page)
  assert.equal(await notInstalled.page.getByRole('button', { name: 'Turn on', exact: true }).count(), 0)
  await captureState(notInstalled.page, 'notInstalled', 'webkit-push-not-installed.png', 'Add to Home Screen')
  receipt.cases.notInstalled = { nextStep: true, on: false }

  const second = await device('second')
  await signIn(second.page, 0)
  await openNotifications(second.page)
  await tapTurnOn(second.page)
  await waitForText(second.page, 'Push notifications are on.', 'the second device On state')
  const twoDevices = await waitFor(() => subscriptionRows([user0.id]), rows => rows.length === 2, 'both device registrations')

  await openAndExpectOn(main.page)
  await main.page.getByRole('button', { name: 'Turn off', exact: true }).filter({ visible: true }).tap()
  await main.page.getByRole('button', { name: 'Turn on', exact: true }).filter({ visible: true }).waitFor({ state: 'visible' })
  const afterOff = await waitFor(() => subscriptionRows([user0.id]), rows => rows.length === 1, 'the first device cleanup')
  await second.page.reload()
  await openAndExpectOn(second.page)
  assert.equal((await subscriptionRows([user0.id])).length, 1, 'Turning one device off must preserve the other')
  assert.equal(await browserSubscriptionHost(second.page), afterOff[0].host, 'The remaining browser subscription must still match')
  receipt.cases.perDeviceOff = { before: twoDevices.length, after: afterOff.length, otherDeviceOn: true }

  await second.page.goto(`${run.url}/profile`)
  await second.page.getByText('Sign out', { exact: true }).filter({ visible: true }).click()
  const confirm = second.page.getByRole('dialog')
  await confirm.getByRole('button', { name: 'Sign out', exact: true }).filter({ visible: true }).click()
  await second.page.waitForURL(url => url.pathname.includes('sign-in'), { timeout: 30000 })
  const afterSignOut = await waitFor(() => subscriptionRows([user0.id]), rows => rows.length === 0, 'account detachment from the server')
  assert.equal(afterSignOut.length, 0)
  await signIn(second.page, 1)
  await openNotifications(second.page)
  await assertNoOn(second.page)
  await second.page.getByRole('button', { name: 'Turn on', exact: true }).filter({ visible: true }).waitFor({ state: 'visible' })
  await tapTurnOn(second.page)
  await waitForText(second.page, 'Push notifications are on.', 'the next account On state')
  const switched = await waitFor(() => subscriptionRows([user1.id]), rows => rows.length === 1, 'the next account registration')
  assert.equal((await subscriptionRows([user0.id])).length, 0, 'The previous account must keep no row on this device')
  assert.ok(switched.every(row => /\.push\.apple\.com$/.test(row.host)))
  receipt.cases.accountSwitch = { previousRows: 0, nextRows: switched.length, nextAccountOn: true }

  const expired = await device('expired')
  await signIn(expired.page, 0)
  await openNotifications(expired.page)
  await tapTurnOn(expired.page)
  await waitForText(expired.page, 'Push notifications are on.', 'On before the session expires')
  const expiring = await waitFor(() => subscriptionRows([user0.id]), rows => rows.length === 1, 'the expiring account registration')
  assert.equal(await browserSubscriptionHost(expired.page), expiring[0].host, 'The expiring browser must hold the registration')
  const nextAccountRows = (await subscriptionRows([user1.id])).length
  await expired.page.evaluate(() => {
    for (const key of Object.keys(localStorage)) if (key.startsWith('sb-')) localStorage.removeItem(key)
  })
  await signIn(expired.page, 1)
  await openNotifications(expired.page)
  await assertNoOn(expired.page)
  await expired.page.getByRole('button', { name: 'Turn on', exact: true }).filter({ visible: true }).waitFor({ state: 'visible' })
  await waitFor(() => subscriptionRows([user0.id]), rows => rows.length === 0, 'the expired account registration removal')
  assert.equal(await browserSubscriptionHost(expired.page), null, 'The browser must drop the previous account subscription')
  assert.equal((await subscriptionRows([user1.id])).length, nextAccountRows, 'The next account must not gain the previous registration')
  await tapTurnOn(expired.page)
  await waitForText(expired.page, 'Push notifications are on.', 'the next account On state after expiry')
  const expiredSwitch = await waitFor(() => subscriptionRows([user1.id]), rows => rows.length === nextAccountRows + 1, 'the next account registration after expiry')
  assert.equal((await subscriptionRows([user0.id])).length, 0, 'The expired account must keep no row on this device')
  const browserHost = await browserSubscriptionHost(expired.page)
  assert.ok(expiredSwitch.some(row => row.host === browserHost), 'The next account must hold the new subscription')
  receipt.cases.expiredSessionSwitch = { previousRows: 0, browserCleared: true, nextRows: expiredSwitch.length, nextAccountOn: true }

  receipt.passed = true
  await writeFile(path.join(dir, 'webkit-push-receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 })
  console.log(`PASS WebKit push journey receipt: ${path.join(dir, 'webkit-push-receipt.json')}`)
} catch (error) {
  receipt.failure = safeFailure(error)
  await writeFile(path.join(dir, 'webkit-push-last-failure.json'), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 }).catch(() => {})
  console.error(`FAIL WebKit push journey; inspect ${path.join(dir, 'webkit-push-last-failure.json')}`)
  process.exitCode = 1
} finally {
  await Promise.race([Promise.all(contexts.map(context => context.close().catch(() => {}))), pause(5000)])
  await browser.close().catch(() => {})
}
