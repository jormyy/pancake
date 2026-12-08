#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { access, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const require = createRequire(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../package.json'))
const { chromium } = require('playwright-core')
const dir = path.resolve(process.argv[2] ?? '')
assert.ok(process.argv[2], 'Usage: node tools/verify/push.mjs EVIDENCE')
const run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
assert.equal(run.dir, dir)
assert.ok(!run.cleanedAt, 'Run cleanup has already completed')
const env = JSON.parse(await readFile(path.join(dir, 'local-env.json'), 'utf8'))
const state = JSON.parse(await readFile(path.join(run.work, 'tests/e2e-state.json'), 'utf8'))
const fixture = JSON.parse(await readFile(path.join(dir, 'fixture.json'), 'utf8'))
assert.ok(state.users[0] && state.users[1] && fixture.sentTradeId)
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const q = value => `'${String(value).replaceAll("'", "''")}'`
const safeFailure = error => String(error?.message ?? error)
  .replace(/(?:postgres(?:ql)?|https?):\/\/[^\s"'<>]+/gi, '<redacted-url>')
  .replace(/[A-Za-z0-9_-]{32,}/g, '<redacted-value>')
  .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '<redacted-email>')
const sql = statement => execFileSync('psql', [env.SUPABASE_DB_URL, '-XqAt', '-v', 'ON_ERROR_STOP=1', '-c', statement], { encoding: 'utf8' }).trim()
const subscriptionCount = userId => Number(sql(`SELECT count(*) FROM public.web_push_subscriptions WHERE user_id=${q(userId)};`))
const waitFor = async (read, check, label, timeout = 30000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await read()
    if (check(value)) return value
    await pause(500)
  }
  throw new Error(`Timed out waiting for ${label}`)
}
const freePort = async () => {
  const server = createServer()
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}
const chromeGroups = profile => {
  const rows = execFileSync('ps', ['-Ao', 'pid=,pgid=,args='], { encoding: 'utf8' }).split('\n')
  return new Set(rows.flatMap(row => {
    const fields = row.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/)
    return fields && fields[3].includes(`--user-data-dir=${profile}`) ? [Number(fields[2])] : []
  }))
}
const workersNotifications = async context => {
  const observer = await context.newPage()
  await observer.goto(`${run.url}/manifest.json`)
  await observer.evaluate(async () => { await navigator.serviceWorker.ready; return true })
  return observer
}
const notificationState = async observer => observer.evaluate(async () => {
  const registration = await navigator.serviceWorker.getRegistration()
  const notifications = registration ? await registration.getNotifications() : []
  return {
    permission: Notification.permission,
    registered: Boolean(registration),
    notifications: notifications.map(notification => ({ title: notification.title, body: notification.body })),
  }
})
const appPages = context => context.pages().filter(page => page.url().startsWith(run.url) && new URL(page.url()).pathname !== '/manifest.json')

const browsers = []
const children = []
const status = { optedIn: { subscribed: false, displayed: false, outboxDelivered: false }, control: { subscribed: false, notificationCount: null } }
const stopChrome = async child => {
  const groups = chromeGroups(child.profile)
  for (const group of groups) {
    try { process.kill(-group, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
  for (let attempt = 0; attempt < 50 && chromeGroups(child.profile).size; attempt++) await pause(100)
  for (const group of chromeGroups(child.profile)) {
    try { process.kill(-group, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
}
const startChrome = async label => {
  const profile = path.join(dir, `push-${label}-${randomUUID()}-chrome-profile`)
  await mkdir(profile, { recursive: false, mode: 0o700 })
  const profileDefaults = path.join(profile, 'Default')
  await mkdir(profileDefaults, { recursive: true, mode: 0o700 })
  await writeFile(path.join(profileDefaults, 'Preferences'), JSON.stringify({
    profile: { content_settings: { exceptions: { notifications: { [`${run.url},*`]: { setting: 1 } } } } },
  }), { mode: 0o600 })
  const port = await freePort()
  const child = spawn(chromePath, [
    `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--no-first-run', '--no-default-browser-check',
    '--window-position=-4000,-4000',
    'about:blank',
  ], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: { PATH: process.env.PATH, HOME: os.homedir(), TMPDIR: os.tmpdir(), LANG: 'en_US.UTF-8' } })
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
  child.unref()
  const record = { child, profile, port }
  children.push(record)
  let browser
  for (let attempt = 0; attempt < 100; attempt++) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1000 }); break } catch { await pause(200) }
  }
  assert.ok(browser, 'Google Chrome remote debugging did not become ready')
  browsers.push(browser)
  const context = browser.contexts()[0]
  return { browser, context, profile, label }
}
const signIn = async (browserState, index) => {
  const user = state.users[index]
  const page = browserState.context.pages()[0] ?? await browserState.context.newPage()
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${run.url}/sign-in`)
  const email = page.locator('input[type="email"]:visible').first()
  const password = page.locator('input[type="password"]:visible').first()
  assert.equal(await page.locator('input[type="email"]:visible').count(), 1, 'Sign-in must show one email field')
  assert.equal(await page.locator('input[type="password"]:visible').count(), 1, 'Sign-in must show one password field')
  await email.click()
  await email.pressSequentially(user.email)
  assert.ok((await email.inputValue()).length > 0, 'Email field did not retain input')
  await password.click()
  await password.pressSequentially(state.password)
  assert.ok((await password.inputValue()).length > 0, 'Password field did not retain input')
  await page.getByRole('button', { name: 'Sign In', exact: true }).filter({ visible: true }).click()
  try {
    await Promise.race([
      page.waitForURL(url => !url.pathname.includes('sign-in'), { timeout: 20000 }),
      page.getByText(user.teamName, { exact: true }).first().waitFor({ state: 'visible', timeout: 20000 }),
    ])
    await page.getByText(user.teamName, { exact: true }).first().waitFor({ state: 'visible', timeout: 20000 })
  } catch {
    const visibleMessage = await page.locator('body').innerText().catch(() => '')
    const safeMessage = visibleMessage.match(/Invalid login credentials\.|Email not confirmed\.|Please fill in all fields\./)?.[0]
    throw new Error(safeMessage ? `Sign-in failed: ${safeMessage}` : 'Sign-in did not reach the seeded team')
  }
  return page
}
const closeApp = async context => {
  for (const page of appPages(context)) await page.close()
  assert.equal(appPages(context).length, 0, 'All Pancake tabs must be closed during delivery')
}

let optedIndex = null
let controlIndex = null
let tradeId = null

try {
  await access(chromePath)
  const sentTradeState = sql(`SELECT status FROM public.trades WHERE id=${q(fixture.sentTradeId)};`)
  const runNumber = sentTradeState === 'pending' ? 1 : 2
  optedIndex = runNumber === 1 ? 0 : 1
  controlIndex = 1 - optedIndex
  tradeId = runNumber === 1 ? fixture.sentTradeId : fixture.receivedTradeId
  const acceptanceState = sql(`SELECT status FROM public.trades WHERE id=${q(tradeId)};`)
  assert.equal(acceptanceState, 'pending', 'No seeded pending trade remains for this pass')
  const initialSubscriptions = JSON.parse(sql(`SELECT coalesce(json_agg(json_build_object('userId', user_id, 'host', split_part(endpoint, '/', 3))), '[]') FROM public.web_push_subscriptions WHERE user_id IN (${q(state.users[0].id)}, ${q(state.users[1].id)});`))
  assert.equal(initialSubscriptions.some(row => row.userId === state.users[controlIndex].id), false, 'Control user already has a push subscription')
  const opted = await startChrome('opted-in')
  let page = await signIn(opted, optedIndex)
  await page.goto(`${run.url}/profile`)
  await page.bringToFront()
  await page.getByText('Notification settings', { exact: true }).click()
  await page.getByText('This device', { exact: true }).waitFor({ state: 'visible' })
  assert.equal(await page.evaluate(() => Notification.permission), 'granted', 'The opted-in Chrome profile must hold notification permission')
  await page.bringToFront()
  let settingsText = await page.locator('body').innerText()
  if (!settingsText.includes('Push notifications are on.')) {
    const turnOn = page.getByRole('button', { name: 'Turn on', exact: true })
    await turnOn.waitFor({ state: 'visible' })
    if (!await turnOn.isEnabled()) {
      const settled = await waitFor(async () => ({ text: await page.locator('body').innerText(), enabled: await turnOn.isEnabled() }), value => value.text.includes('Push notifications are on.') || value.enabled, 'notification enable action to settle', 60000)
      settingsText = settled.text
      assert.ok(settled.enabled || settingsText.includes('Push notifications are on.'), 'Notification enable action did not settle')
    }
    if (!settingsText.includes('Push notifications are on.')) {
      await turnOn.click()
      for (let attempt = 0; attempt < 60; attempt++) {
        settingsText = await page.locator('body').innerText()
        if (settingsText.includes('Push notifications are on.')) break
        await pause(500)
      }
    }
  }
  if (!settingsText.includes('Push notifications are on.')) {
    const statusLines = settingsText.split('\n').map(line => line.trim()).filter(line => ['This device', 'Get alerts for trades, waivers, and drafts.', 'Push notifications are not available yet.', 'Notifications are blocked. Allow them for Pancake in your device or browser settings, then reopen the app.', 'This browser does not support push notifications.', 'Turn on', 'Turn off', 'Test'].includes(line))
    const alerts = await page.evaluate(() => (window.__pancakeAlerts ?? []).map(value => String(value)))
    const safeAlert = alerts.at(-1)?.replace(/https?:\/\/\S+/g, '<url>').replace(/[A-Za-z0-9_-]{32,}/g, '<value>').replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '<email>').slice(0, 240)
    throw new Error(`Push opt-in did not complete: ${statusLines.join(' | ') || 'no device status shown'}${safeAlert ? ` | ${safeAlert}` : ''}`)
  }
  const optedRow = await waitFor(
    async () => JSON.parse(sql(`SELECT coalesce(json_agg(split_part(endpoint, '/', 3)), '[]') FROM public.web_push_subscriptions WHERE user_id=${q(state.users[optedIndex].id)};`)),
    hosts => hosts.length > 0,
    'opted-in Web Push subscription',
  )
  assert.ok(optedRow.every(host => /^[a-z0-9.-]+$/.test(host)), 'Subscription host must be safe for the receipt')
  status.optedIn.subscribed = true
  await closeApp(opted.context)

  const control = await startChrome('control')
  page = await signIn(control, controlIndex)
  await page.goto(`${run.url}/trades`)
  const accept = page.locator(`[data-testid="trade-accept-${tradeId}"]`)
  await accept.waitFor({ state: 'visible', timeout: 20000 })
  await accept.click()
  const reviewAccept = page.getByTestId('trade-confirm-accept')
  await reviewAccept.waitFor({ state: 'visible', timeout: 20000 })
  const rosterStatus = page.getByTestId('trade-roster-status')
  await waitFor(async () => (await rosterStatus.innerText()).trim(), value => value !== 'Checking roster…', 'trade roster preview')
  if (!await reviewAccept.isEnabled()) {
    const dropChoices = page.getByRole('radio', { name: /^Drop .+ at completion$/ }).filter({ visible: true })
    let selectedDrop = false
    for (let index = 0; index < await dropChoices.count(); index++) {
      const choice = dropChoices.nth(index)
      if (await choice.isEnabled()) {
        await choice.click()
        selectedDrop = true
        break
      }
    }
    if (!selectedDrop) {
      const choices = await dropChoices.evaluateAll(nodes => nodes.slice(0, 12).map(node => ({ label: node.getAttribute('aria-label'), disabled: node.getAttribute('aria-disabled') })))
      throw new Error(`Trade review needs an enabled roster drop choice (${(await rosterStatus.innerText()).trim()}; ${JSON.stringify(choices)})`)
    }
  }
  await reviewAccept.waitFor({ state: 'visible', timeout: 20000 })
  await waitFor(() => reviewAccept.isEnabled(), enabled => enabled, 'valid trade acceptance review')
  await reviewAccept.click()
  await waitFor(
    () => sql(`SELECT status FROM public.trades WHERE id=${q(tradeId)};`),
    state => ['accepted', 'completed'].includes(state),
    'real trade acceptance persistence',
  )
  const controlSubs = JSON.parse(sql(`SELECT coalesce(json_agg(split_part(endpoint, '/', 3)), '[]') FROM public.web_push_subscriptions WHERE user_id=${q(state.users[controlIndex].id)};`))
  assert.equal(controlSubs.length, 0, 'Control user registered a push subscription')
  status.control.subscribed = false
  await closeApp(control.context)
  assert.ok(subscriptionCount(state.users[optedIndex].id) > 0, 'Opted-in subscription must remain stored after closing app tabs')
  const optedObserver = await workersNotifications(opted.context)
  const controlObserver = await workersNotifications(control.context)
  assert.equal(await optedObserver.evaluate(() => Notification.permission), 'granted', 'The opted-in profile must still hold notification permission before delivery')
  assert.equal(await controlObserver.evaluate(() => Notification.permission), 'granted', 'The control profile must hold notification permission before delivery')
  assert.equal(appPages(opted.context).length + appPages(control.context).length, 0, 'No Pancake app tabs may be open during delivery')
  assert.ok(subscriptionCount(state.users[optedIndex].id) > 0, 'Opted-in subscription must remain stored through background event delivery')

  const functions = Object.fromEntries((await readFile(path.join(dir, 'functions.env'), 'utf8')).trim().split('\n').map(line => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)] }))
  assert.ok(functions.PANCAKE_EDGE_INTERNAL_TOKEN)
  const eventId = `verify-push-${Date.now()}`
  const response = await fetch(`${env.E2E_SUPABASE_URL}/functions/v1/process-trades`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-function-token': functions.PANCAKE_EDGE_INTERNAL_TOKEN, 'x-request-id': eventId }, body: '{}' })
  assert.ok(response.ok, `process-trades returned ${response.status}`)
  await response.arrayBuffer()

  const optedOutbox = await waitFor(
    async () => JSON.parse(sql(`SELECT coalesce(json_agg(json_build_object('event', event_type, 'delivered', web_delivered_at IS NOT NULL)), '[]') FROM public.notification_outbox WHERE member_id IN (SELECT id FROM public.league_members WHERE user_id=${q(state.users[optedIndex].id)}) AND data->>'tradeId'=${q(tradeId)} AND event_type IN ('trade_accepted', 'trade_completed');`)),
    rows => rows.length > 0 && rows.every(row => row.delivered),
    'web delivery recorded in notification outbox',
    60000,
  )
  status.optedIn.outboxDelivered = true
  const optedNotificationState = await waitFor(
    () => notificationState(optedObserver),
    value => value.permission === 'granted' && value.registered && value.notifications.some(notification => notification.title === 'Pancake'),
    'displayed opted-in Pancake notification',
    30000,
  )
  const optedNotifications = optedNotificationState.notifications
  status.optedIn.displayed = true
  const controlNotificationState = await notificationState(controlObserver)
  const controlNotifications = controlNotificationState.notifications
  status.control.notificationCount = controlNotifications.length
  assert.equal(controlNotifications.length, 0, 'Control user received a notification')
  const outboxControl = JSON.parse(sql(`SELECT count(*) FROM public.notification_outbox WHERE member_id IN (SELECT id FROM public.league_members WHERE user_id=${q(state.users[controlIndex].id)}) AND data->>'tradeId'=${q(tradeId)} AND event_type IN ('trade_accepted', 'trade_completed') AND web_delivered_at IS NOT NULL;`))
  assert.equal(Number(outboxControl), 0, 'Control user has a web-delivered outbox row')
  await optedObserver.close()
  if (runNumber === 1) {
    page = await opted.context.newPage()
    await page.goto(`${run.url}/profile`)
    await page.getByText('Notification settings', { exact: true }).click()
    await page.getByRole('button', { name: 'Turn off', exact: true }).click()
    await page.getByRole('button', { name: 'Turn on', exact: true }).waitFor({ state: 'visible', timeout: 15000 })
    assert.equal(subscriptionCount(state.users[optedIndex].id), 0, 'Opted-in subscription cleanup did not persist')
  }
  const receipt = {
    version: 1,
    runId: run.id,
    pass: runNumber,
    checkedAt: new Date().toISOString(),
    event: { kind: 'trade accepted through the visible Accept control', persisted: true },
    optedIn: { seedIndex: optedIndex, subscriptionStored: true, subscriptionHosts: optedRow, notificationDisplayed: true, notificationTitle: optedNotifications.find(notification => notification.title === 'Pancake').title, appTabsOpenAtDelivery: false, outboxRows: optedOutbox.length, allWebDelivered: true },
    control: { seedIndex: controlIndex, subscriptionStored: false, notificationCount: 0, appTabsOpenAtDelivery: false, webDeliveredOutboxRows: 0 },
    passed: true,
  }
  let previous = null
  try { previous = JSON.parse(await readFile(path.join(dir, 'push-receipt.json'), 'utf8')) } catch {}
  const priorPasses = Array.isArray(previous?.passes) ? previous.passes : previous?.passed ? [previous] : []
  const passes = [...priorPasses.filter(item => item.pass !== receipt.pass), receipt].sort((left, right) => left.pass - right.pass)
  await writeFile(path.join(dir, 'push-receipt.json'), JSON.stringify({ version: 1, runId: run.id, checkedAt: receipt.checkedAt, passed: passes.length === 2 && passes.every(item => item.passed), passes }, null, 2) + '\n', { mode: 0o600 })
  console.log(`PASS desktop Web Push receipt: ${path.join(dir, 'push-receipt.json')}`)
} catch (error) {
  let diagnostics = null
  if (optedIndex !== null && tradeId) {
    try {
      diagnostics = {
        optedInStoredSubscription: subscriptionCount(state.users[optedIndex].id) > 0,
        outbox: JSON.parse(sql(`SELECT coalesce(json_agg(json_build_object('event', event_type, 'web_delivered', web_delivered_at IS NOT NULL, 'web_failed', web_failed_at IS NOT NULL, 'suppression_reason', suppression_reason)), '[]') FROM public.notification_outbox WHERE member_id IN (SELECT id FROM public.league_members WHERE user_id=${q(state.users[optedIndex].id)}) AND data->>'tradeId'=${q(tradeId)};`)),
      }
    } catch {}
  }
  await writeFile(path.join(dir, 'push-last-failure.json'), JSON.stringify({ runId: run.id, checkedAt: new Date().toISOString(), status, diagnostics, failure: safeFailure(error) }, null, 2) + '\n', { mode: 0o600 }).catch(() => {})
  console.error(`FAIL desktop Web Push journey; inspect ${path.join(dir, 'push-last-failure.json')}`)
  process.exitCode = 1
} finally {
  const closing = Promise.all(browsers.map(browser => browser.close().catch(() => {})))
  await Promise.race([closing, pause(3000)])
  for (const child of children.reverse()) await stopChrome(child).catch(() => {})
  await closing
  for (const child of children) await rm(child.profile, { recursive: true, force: true }).catch(() => {})
}
