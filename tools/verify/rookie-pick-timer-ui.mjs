#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { webkit } from 'playwright'
import { requireLocal } from './run.mjs'

const OFFICIAL_LEAGUE_ID = 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd'
const dir = path.resolve(process.argv[2] ?? '')
const run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
assert.equal(run.dir, dir)
assert.ok(run.readyAt && !run.cleanedAt)
requireLocal(run.url)
const env = JSON.parse(await readFile(path.join(dir, 'local-env.json'), 'utf8'))
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(env.SUPABASE_DB_URL).hostname))
const credentials = JSON.parse(await readFile(path.join(run.work, 'tests/e2e-state.json'), 'utf8'))
const source = {
  head: execFileSync('git', ['-C', run.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  stackRevision: run.sha,
  uncommitted: execFileSync('git', ['-C', run.repo, 'status', '--porcelain'], { encoding: 'utf8' }).split('\n').filter(Boolean),
}
const out = path.join(path.dirname(dir), 'rookie-pick-timer-ui')
await mkdir(out, { recursive: true })
const receipts = { source, steps: [], screenshots: [], passes: [], failures: [] }
const record = (step, details) => { receipts.steps.push({ step, ...details }); console.log(`${step}: ${JSON.stringify(details)}`) }
const check = (condition, message) => { if (!condition) { receipts.failures.push(message); console.log(`FAIL ${message}`) } else { receipts.passes.push(message); console.log(`PASS ${message}`) } }
const q = value => `'${String(value).replaceAll("'", "''")}'`
const sql = statement => execFileSync('psql', [env.SUPABASE_DB_URL, '-XqAt', '-v', 'ON_ERROR_STOP=1'], { input: statement, encoding: 'utf8' }).trim()
const db = statement => JSON.parse(sql(`SELECT coalesce((${statement})::text, 'null')`).split('\n').at(-1))

function seedLeague(id, name) {
  sql(`
BEGIN;
SET LOCAL session_replication_role = replica;
DO $purge$ DECLARE v_table record; BEGIN
  FOR v_table IN SELECT c.table_schema, c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.column_name = 'league_id' AND c.table_schema IN ('public','private') AND t.table_type = 'BASE TABLE'
  LOOP EXECUTE format('DELETE FROM %I.%I WHERE league_id = $1', v_table.table_schema, v_table.table_name) USING ${q(id)}::uuid; END LOOP;
  DELETE FROM leagues WHERE id = ${q(id)}::uuid;
END $purge$;
SET LOCAL session_replication_role = origin;
INSERT INTO leagues(id,name,slug,commissioner_id,status,roster_size,ir_slots,taxi_slots,rookie_draft_order,team_limit)
  VALUES (${q(id)}, ${q(name)}, ${q(`pick-timer-ui-${id.slice(0, 8)}`)}, ${q(credentials.users[0].id)}, 'offseason', 10, 0, 2, 'linear', 2);
INSERT INTO league_members(league_id,user_id,role,team_name,joined_at) VALUES
  (${q(id)}, ${q(credentials.users[0].id)}, 'commissioner', 'Alpha', now() - interval '2 minutes'),
  (${q(id)}, ${q(credentials.users[1].id)}, 'manager', 'Beta', now() - interval '1 minute');
INSERT INTO league_seasons(league_id,season_year,is_current) VALUES (${q(id)}, 2028, true);
INSERT INTO draft_picks(league_id,season_year,round,original_owner_id,current_owner_id)
  SELECT ${q(id)}, 2027, r, m.id, m.id FROM generate_series(1,3) r, league_members m WHERE m.league_id = ${q(id)};
COMMIT;`)
}

const officialName = 'Renamed Club ui'
const controlName = 'OFFICIAL LEAGUE'
const controlId = randomUUID()
for (const stale of db(`SELECT coalesce(json_agg(id), '[]') FROM leagues WHERE upper(name) = ${q(controlName)} AND id <> ${q(OFFICIAL_LEAGUE_ID)}`)) seedLeague(stale, controlName)
sql(`DELETE FROM leagues WHERE upper(name) = ${q(controlName)} AND id <> ${q(OFFICIAL_LEAGUE_ID)};`)
seedLeague(OFFICIAL_LEAGUE_ID, officialName)
seedLeague(controlId, controlName)
record('seeded', { official: OFFICIAL_LEAGUE_ID, control: controlId })

const browser = await webkit.launch({ headless: true })
const session = async (name, userIndex, width, height) => {
  const touch = width < 960
  const context = await browser.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch })
  const page = await context.newPage()
  page.setDefaultTimeout(20000)
  const user = credentials.users[userIndex]
  await page.goto(run.url + '/sign-in')
  await page.waitForLoadState('networkidle')
  await page.getByPlaceholder('you@example.com').filter({ visible: true }).fill(user.email)
  await page.getByPlaceholder('Your password').filter({ visible: true }).fill(credentials.password)
  await page.getByRole('button', { name: 'Sign In', exact: true }).filter({ visible: true }).click()
  await page.waitForURL(url => !url.pathname.includes('sign-in'))
  return { name, page, context, touch, width }
}
const control = (s, name, role = 'button') => s.page.getByRole(role, { name, exact: true }).filter({ visible: true }).first()
const activate = async (s, target) => { if (s.touch) await target.tap(); else await target.click() }
const press = async (s, name, role = 'button') => { const target = control(s, name, role); await target.waitFor(); await activate(s, target) }
const settle = s => s.page.waitForTimeout(1200)
const checked = async (s, name) => (await control(s, name, 'radio').getAttribute('aria-checked')) === 'true'
const visibleText = async s => s.page.locator('body').innerText()
const shot = async (s, label, { fullPage = false } = {}) => {
  assert.equal(await s.page.locator('input[type="password"]').evaluateAll(nodes => nodes.some(node => node.value)), false)
  const file = path.join(out, `${label}-${s.width}.png`)
  await s.page.screenshot({ path: file, fullPage })
  await writeFile(file.replace(/\.png$/, '.txt'), await s.page.locator('body').ariaSnapshot())
  const layout = await s.page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }))
  check(layout.scrollWidth <= layout.width + 1, `${label}-${s.width} fits without horizontal overflow (${layout.scrollWidth} <= ${layout.width})`)
  const clipped = await s.page.getByRole('radio').filter({ visible: true }).evaluateAll(nodes => nodes.flatMap(node => [...node.querySelectorAll('*')].filter(child => child.childElementCount === 0 && child.scrollWidth > child.clientWidth + 1).map(() => node.getAttribute('aria-label'))))
  const timerRows = await s.page.getByRole('radiogroup', { name: /^(Rookie draft timer|Pick timer)$/ }).filter({ visible: true }).evaluateAll(groups => groups.map(group => new Set([...group.querySelectorAll('[role="radio"]')].map(radio => Math.round(radio.getBoundingClientRect().top))).size))
  check(timerRows.every(rows => rows <= 2), `${label}-${s.width} keeps the pick timer choices to at most two lines (${timerRows.join(', ') || 'none'})`)
  check(clipped.length === 0, `${label}-${s.width} shows every choice label in full${clipped.length ? ` (clipped: ${clipped.join(', ')})` : ''}`)
  receipts.screenshots.push(file)
}
const switchLeague = async (s, name) => {
  await press(s, 'Switch league')
  await press(s, `Switch to ${name}`)
  await s.page.waitForTimeout(800)
}
const openDraftTab = async s => {
  await press(s, 'League', 'link')
  await settle(s)
  const panel = s.page.getByRole('tabpanel', { name: 'Draft league section' }).filter({ visible: true })
  if (!(await panel.count())) await press(s, 'Draft')
  await panel.first().waitFor()
  await settle(s)
}
const openRoom = async s => {
  const join = s.page.getByRole('button', { name: /^(Join|Resume) Rookie Draft$/ }).filter({ visible: true }).first()
  await join.waitFor()
  await activate(s, join)
  await s.page.waitForURL(url => url.pathname.includes('rookie-draft-room'))
  await settle(s)
}
const openSettings = async s => {
  await s.page.goto(run.url + '/commissioner-settings')
  await s.page.waitForLoadState('networkidle')
  await settle(s)
}
const scrollToPickTimer = async s => {
  const group = s.page.getByRole('radiogroup', { name: 'Pick timer' }).filter({ visible: true }).first()
  await group.waitFor()
  await group.scrollIntoViewIfNeeded()
  await s.page.getByText('Rookie draft', { exact: true }).filter({ visible: true }).first().scrollIntoViewIfNeeded()
  await s.page.waitForTimeout(400)
}
const leagueTimer = id => db(`SELECT json_build_object('seconds', rookie_pick_timer_seconds, 'unlimited', rookie_pick_timer_unlimited) FROM leagues WHERE id = ${q(id)}`)
const sessions = []
process.on('uncaughtException', async error => {
  for (const s of sessions) await s.page.screenshot({ path: path.join(out, `failure-${s.name}.png`) }).catch(() => {})
  console.error(error)
  process.exit(1)
})

async function apiAs(userIndex, route, body) {
  const auth = await fetch(`${env.E2E_SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: env.E2E_SUPABASE_PUBLISHABLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ email: credentials.users[userIndex].email, password: credentials.password }),
  }).then(response => response.json())
  const response = await fetch(`${env.E2E_API_BASE_URL}${route}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${auth.access_token}`, apikey: env.E2E_SUPABASE_PUBLISHABLE_KEY, 'content-type': 'application/json', 'x-request-id': randomUUID() },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}
const latestDraft = (leagueId, mock = false) => db(`SELECT json_build_object('id', id, 'seconds', pick_timer_seconds, 'openingNight', opening_night_completion) FROM drafts WHERE league_id = ${q(leagueId)} AND is_mock = ${mock} ORDER BY created_at DESC LIMIT 1`)
const pickTimerGroup = s => s.page.getByRole('radiogroup', { name: 'Pick timer' }).filter({ visible: true })
const roomLabel = text => (text.match(/Pick timer: [^\n]*/) ?? [null])[0]

async function startFromSetup(s, labelPattern, shotLabel) {
  let confirmText = ''
  s.page.on('dialog', dialog => { confirmText += dialog.message(); record('dialog', { message: dialog.message() }); dialog.accept() })
  const startButton = s.page.getByRole('button', { name: labelPattern }).filter({ visible: true }).first()
  await startButton.waitFor()
  await activate(s, startButton)
  const confirmStart = s.page.getByRole('button', { name: /^Start Rookie$|^Confirm$/ }).filter({ visible: true })
  await confirmStart.first().waitFor({ timeout: 5000 }).then(async () => {
    confirmText += await visibleText(s)
    await shot(s, shotLabel)
    await activate(s, confirmStart.first())
  }).catch(() => {})
  await s.page.waitForURL(url => url.pathname.includes('rookie-draft-room'))
  return confirmText
}

for (const [width, height] of [[375, 812], [390, 844], [1440, 1000]]) {
  const alpha = await session(`alpha-${width}`, 0, width, height)
  sessions.push(alpha)
  await switchLeague(alpha, officialName)
  await openDraftTab(alpha)
  const setupText = await visibleText(alpha)
  check(await pickTimerGroup(alpha).count() === 1 && /\bPick timer\b/i.test(setupText), `${width}: Official setup labels the setting Pick timer`)
  check(await checked(alpha, '1209600 seconds'), `${width}: Official setup selects 2 weeks by default`)
  check((await control(alpha, '1209600 seconds', 'radio').innerText()).trim() === '2 weeks', `${width}: the selected Official option reads 2 weeks`)
  check(await control(alpha, 'Unlimited time per pick', 'radio').count() === 1 && await control(alpha, '300 seconds', 'radio').count() === 1, `${width}: Official setup offers shorter choices and Unlimited`)
  await shot(alpha, 'official-setup-default')
  await press(alpha, 'Unlimited time per pick', 'radio')
  await settle(alpha)
  check(await checked(alpha, 'Unlimited time per pick') && (await visibleText(alpha)).includes('Starting the draft saves this pick timer for the league.'), `${width}: choosing Unlimited in setup says starting saves it`)
  await shot(alpha, 'official-setup-unlimited-chosen')
  await press(alpha, '1209600 seconds', 'radio')
  await settle(alpha)

  await openSettings(alpha)
  await scrollToPickTimer(alpha)
  check(await checked(alpha, '1209600 seconds') && /\bPick timer\b/i.test(await visibleText(alpha)), `${width}: Official League Settings shows Pick timer at 2 weeks`)
  await shot(alpha, 'official-settings-default')

  await switchLeague(alpha, controlName)
  await openSettings(alpha)
  const controlSettings = await visibleText(alpha)
  check(await pickTimerGroup(alpha).count() === 0 && !/Pick timer/i.test(controlSettings) && !/^Rookie draft$/im.test(controlSettings), `${width}: OFFICIAL LEAGUE settings have no Pick timer section`)
  await openDraftTab(alpha)
  const controlSetup = await visibleText(alpha)
  check(await checked(alpha, '60 seconds') && await pickTimerGroup(alpha).count() === 0 && /^Timer$/im.test(controlSetup) && !/Pick timer/i.test(controlSetup), `${width}: OFFICIAL LEAGUE setup keeps the Timer control at 1 minute`)
  check(await control(alpha, 'Unlimited time per pick', 'radio').count() === 0 && await control(alpha, '1209600 seconds', 'radio').count() === 0, `${width}: OFFICIAL LEAGUE setup has no Unlimited or 2 weeks`)
  await shot(alpha, 'control-setup-default')
  await alpha.context.close()
  sessions.pop()
}

const desk = await session('alpha-settings-1440', 0, 1440, 1000)
sessions.push(desk)
await switchLeague(desk, officialName)
await openSettings(desk)
await scrollToPickTimer(desk)
await press(desk, 'Unlimited time per pick', 'radio')
await press(desk, 'Save league settings')
await desk.page.waitForTimeout(2500)
const savedUnlimited = leagueTimer(OFFICIAL_LEAGUE_ID)
check(savedUnlimited.unlimited === true, 'Saving Unlimited in League Settings persists it')
await desk.page.reload()
await desk.page.waitForLoadState('networkidle')
await openSettings(desk)
await scrollToPickTimer(desk)
check(await checked(desk, 'Unlimited time per pick'), 'League Settings shows Unlimited after reopening')
await shot(desk, 'official-settings-unlimited-reopened')
await press(desk, '1209600 seconds', 'radio')
await press(desk, 'Save league settings')
await desk.page.waitForTimeout(2500)
const restored = leagueTimer(OFFICIAL_LEAGUE_ID)
check(restored.unlimited === false && restored.seconds === 1209600, 'Restoring 2 weeks in League Settings persists it')
record('settings-persistence', { savedUnlimited, restored })
await desk.context.close()
sessions.pop()

const phoneManager = await session('beta-settings-390', 1, 390, 844)
sessions.push(phoneManager)
await switchLeague(phoneManager, officialName)
await openSettings(phoneManager)
check((await visibleText(phoneManager)).includes('Commissioner access required') && await pickTimerGroup(phoneManager).count() === 0, 'A manager has no League Settings pick timer')
await shot(phoneManager, 'manager-settings-denied')
await switchLeague(phoneManager, officialName)
await openDraftTab(phoneManager)
check(await pickTimerGroup(phoneManager).count() === 0, 'A manager has no setup pick timer')
await phoneManager.context.close()
sessions.pop()

const unlimitedStarter = await session('alpha-start-unlimited-390', 0, 390, 844)
sessions.push(unlimitedStarter)
await switchLeague(unlimitedStarter, officialName)
await openDraftTab(unlimitedStarter)
await press(unlimitedStarter, 'Unlimited time per pick', 'radio')
await settle(unlimitedStarter)
const unlimitedConfirm = await startFromSetup(unlimitedStarter, /^Start rookie draft, \d+ rounds, unlimited time per pick/, 'official-start-unlimited-confirm')
check(unlimitedConfirm.includes('Unlimited time per pick'), 'Unlimited start confirmation states Unlimited time per pick')
await unlimitedStarter.context.close()
sessions.pop()
const unlimitedDraft = latestDraft(OFFICIAL_LEAGUE_ID)
check(unlimitedDraft.seconds === null && leagueTimer(OFFICIAL_LEAGUE_ID).unlimited === true, 'The phone start stores Unlimited and saves it for the league')
record('official-unlimited-started', unlimitedDraft)

for (const [width, height] of [[390, 844], [1440, 1000]]) {
  const beta = await session(`beta-unlimited-${width}`, 1, width, height)
  sessions.push(beta)
  await switchLeague(beta, officialName)
  await openDraftTab(beta)
  await openRoom(beta)
  for (const pass of ['open', 'reload']) {
    if (pass === 'reload') {
      await beta.page.reload()
      await beta.page.waitForLoadState('networkidle')
      await settle(beta)
    }
    const roomText = await visibleText(beta)
    check(roomLabel(roomText) === 'Pick timer: Unlimited', `${width} ${pass}: manager sees Pick timer: Unlimited`)
    check(!/\b\d+:\d{2}\b|\b\d+h( \d+m)?\b/.test(roomText.split('Pick timer')[0]), `${width} ${pass}: no countdown is shown for Unlimited`)
    await shot(beta, `official-room-unlimited-${pass}`)
  }
  await beta.context.close()
  sessions.pop()
}

seedLeague(OFFICIAL_LEAGUE_ID, officialName)
const starter = await session('alpha-start-1440', 0, 1440, 1000)
sessions.push(starter)
await switchLeague(starter, officialName)
await openDraftTab(starter)
const twoWeekConfirm = await startFromSetup(starter, /^Start rookie draft, \d+ rounds, 1209600 second timer/, 'official-start-confirm')
check(twoWeekConfirm.includes('2 weeks per pick') && twoWeekConfirm.includes('Opening night does not finish this draft.'), 'Start confirmation states 2 weeks per pick and that opening night does not finish it')
await starter.context.close()
sessions.pop()
const officialDraft = latestDraft(OFFICIAL_LEAGUE_ID)
check(officialDraft.seconds === 1209600 && officialDraft.openingNight === false, 'The draft started from the setup screen stores 2 weeks and is not finished at opening night')
record('official-started', officialDraft)
const memberOf = index => db(`SELECT to_json(id) FROM league_members WHERE league_id = ${q(OFFICIAL_LEAGUE_ID)} AND user_id = ${q(credentials.users[index].id)}`)
const mockRoom = await apiAs(0, '/draft/mock-room/create', { leagueId: OFFICIAL_LEAGUE_ID, memberId: memberOf(0), draftType: 'snake', roomName: 'Timer mock', rounds: 1 })
const mockId = mockRoom.body?.draft?.id ?? mockRoom.body?.draft?.draft_id
await apiAs(1, `/draft/${mockId}/join-mock-room`, { memberId: memberOf(1) })
const mock = await apiAs(0, `/draft/${mockId}/start-mock-room`, { memberId: memberOf(0) })
const mockDraft = latestDraft(OFFICIAL_LEAGUE_ID, true)
check(mock.status === 200 && mockDraft.seconds === 60, 'An Official League rookie mock keeps one minute')
record('official-mock', { status: mock.status, mockDraft })

const controlStarter = await session('alpha-control-start-1440', 0, 1440, 1000)
sessions.push(controlStarter)
await switchLeague(controlStarter, controlName)
await openDraftTab(controlStarter)
await press(controlStarter, '300 seconds', 'radio')
await settle(controlStarter)
await startFromSetup(controlStarter, /^Start rookie draft, \d+ rounds, 300 second timer/, 'control-start-confirm')
await controlStarter.context.close()
sessions.pop()
const controlDraft = latestDraft(controlId)
check(controlDraft.seconds === 300 && controlDraft.openingNight === true, 'OFFICIAL LEAGUE start keeps its per-start custom timer and opening-night finish')
record('control-started', controlDraft)

for (const [width, height] of [[390, 844], [1440, 1000]]) {
  const beta = await session(`beta-${width}`, 1, width, height)
  sessions.push(beta)
  await switchLeague(beta, officialName)
  await openDraftTab(beta)
  await openRoom(beta)
  const timedText = await visibleText(beta)
  check(roomLabel(timedText) === 'Pick timer: 2 weeks', `${width}: manager sees Pick timer: 2 weeks in the room`)
  check(/\b3[0-9]{2}h\b/.test(timedText), `${width}: the 2 week room shows its countdown`)
  await shot(beta, 'official-room-two-weeks')

  await beta.page.goto(`${run.url}/rookie-draft-room?draftId=${mockDraft.id}`)
  await beta.page.waitForLoadState('networkidle')
  await settle(beta)
  const mockText = await visibleText(beta)
  check(roomLabel(mockText) === null && /\b0:[0-5]\d\b|\b1:00\b/.test(mockText), `${width}: Official mock room has no Pick timer label and keeps its minute clock`)
  await shot(beta, 'official-mock-room')

  await switchLeague(beta, controlName)
  await openDraftTab(beta)
  await openRoom(beta)
  const controlText = await visibleText(beta)
  check(roomLabel(controlText) === null && /\b[0-5]:[0-5]\d\b/.test(controlText), `${width}: OFFICIAL LEAGUE room has no Pick timer label and shows its clock`)
  await shot(beta, 'control-room')
  await beta.context.close()
  sessions.pop()
}

await browser.close()
const exactHead = source.head === source.stackRevision && source.uncommitted.length === 0
await writeFile(path.join(out, 'ui-receipt.json'), JSON.stringify({ ...receipts, exactHead, passed: receipts.failures.length === 0 }, null, 2) + '\n')
console.log(`${receipts.failures.length ? 'FAILED' : 'ALL PASSED'} ${receipts.passes.length}/${receipts.passes.length + receipts.failures.length} head ${source.head.slice(0, 8)} stack ${source.stackRevision.slice(0, 8)} uncommitted ${source.uncommitted.length}`)
if (receipts.failures.length) process.exitCode = 1
