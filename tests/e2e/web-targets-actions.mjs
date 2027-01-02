import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { WEB_TARGETS, openWebTarget, pressWebControl, readWebLayout, pinWebTargetLeague, navigateWebTarget, reloadWebTarget, waitForWebAuthForm, waitForWebTargetReads } from './web-targets-browser.mjs'
import { setupTradeGameplayFixture, findAvailablePlayers, createFixtureResourceOwner } from './trade-fixture.mjs'
import { runWithScenarioResourceOwner } from './scenario-resource-owner.mjs'
import { auditWebDraftActions } from './web-targets-draft-actions.mjs'
import { auditWebCommissionerActions } from './web-targets-commissioner-actions.mjs'
import { auditWebPlayerActions } from './web-targets-player-actions.mjs'
import { auditWebAuthActions } from './web-targets-auth-actions.mjs'
import { auditWebNotificationActions } from './web-targets-notification-actions.mjs'
import { auditWebMockActions } from './web-targets-mock-actions.mjs'
import { auditWebPanelActions } from './web-targets-panel-actions.mjs'
import { auditWebInviteActions } from './web-targets-invite-actions.mjs'
import { ensureSyntheticSeasonWeeks } from './soak-fixtures.mjs'

const root = process.cwd()
const db = async (operation) => { const result = await operation; if (result.error) throw new Error(result.error.message ?? String(result.error)); return result.data }
const wait = async (probe) => { for (let i = 0; i < 100; i += 1) { if (await probe()) return; await new Promise((resolve) => setTimeout(resolve, 200)) } throw new Error('Saved state did not match the browser action') }

export async function submitWebClaim(button, press, drops, index) {
  await wait(() => button('Submit waiver claim').isEnabled())
  if (index === 1) assert.equal(await button(`Select ${drops[0].display_name} to drop`).isDisabled(), true, 'A player promised to the first claim is locked')
  await press(button(`Select ${drops[index].display_name} to drop`))
  await press(button('Submit waiver claim'))
}

async function checkRefusedReserveDrop(page, reserve, incoming) {
  const row = page.getByRole('button', { name: `Select ${reserve} to drop`, exact: true })
  await row.scrollIntoViewIfNeeded()
  const position = () => row.evaluate(node => node.getBoundingClientRect().top)
  const before = await position()
  await row.tap()
  assert.equal(await position(), before, 'Refusing an IR drop moved the claim list')
  await page.getByText(`Dropping ${reserve} does not make room for ${incoming}.`, { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Dismiss', exact: true }).tap()
}

export async function runWebActionTargets({ artifactDir, season = 0 }) {
  const frontend = process.env.E2E_FRONTEND_URL ?? 'http://127.0.0.1:8082'
  assert.equal(new URL(frontend).hostname, '127.0.0.1')
  assert.equal(new URL(process.env.E2E_SUPABASE_URL).hostname, '127.0.0.1')
  const env = { supabaseUrl: process.env.E2E_SUPABASE_URL, anonKey: process.env.E2E_SUPABASE_PUBLISHABLE_KEY,
    serviceRoleKey: process.env.E2E_PANCAKE_SUPABASE_SECRET_KEY, frontendUrl: frontend, apiBaseUrl: process.env.E2E_API_BASE_URL }
  const results = []
  for (const target of WEB_TARGETS.filter((target) => !process.env.E2E_WEB_TARGET_FILTER || target.id.includes(process.env.E2E_WEB_TARGET_FILTER))) {
    await runWithScenarioResourceOwner('extra web actions', async (resourceOwner) => {
      const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true })
      const calendarYears = new Set()
      const extra = createFixtureResourceOwner(fixture.admin)
      const dir = path.join(artifactDir, target.id)
      await mkdir(dir, { recursive: true })
      const { browser, context, page } = await openWebTarget(target, dir, { serviceWorkers: 'block' })
      const panels = []
      const api = []
      page.on('response', async (response) => {
        if (!response.url().includes('/functions/v1/api/')) return
        const entry = { url: response.url(), status: response.status(), error: null }
        api.push(entry)
        if (response.status() >= 400) entry.error = await response.json().then((body) => body.error ?? body.message ?? null).catch(() => 'Unreadable error response')
      })
      const inspect = async () => {
        const layout = await readWebLayout(page, target.insets)
        assert.equal(layout.client.width, target.viewport.width)
        assert.equal(layout.client.height, target.viewport.height)
        assert.ok(layout.overflow <= 1, `Horizontal overflow: ${layout.overflow}px`)
        for (const input of layout.inputs) assert.ok(input.font >= 16, `${input.label}: ${input.font}px text input`)
        const sheets = await page.locator('[id^="sheet-"]:not([id^="sheet-title-"])').evaluateAll((nodes) => nodes
          .filter((node) => node.isConnected && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
          .map((node) => { const rect = node.getBoundingClientRect(); return { bottom: parseFloat(getComputedStyle(node).paddingBottom), x: rect.x, right: rect.right } }))
        for (const detail of sheets) {
          assert.ok(detail.x >= -1 && detail.right <= target.viewport.width + 1, 'Sheet clips horizontally')
          if (target.mobile) assert.equal(detail.bottom, target.insets.bottom, 'Sheet must apply its bottom inset once')
        }
        panels.push({ inputs: layout.inputs, overflow: layout.overflow, sheets })
      }
      const press = async (locator) => {
        await locator.evaluate((node) => node.scrollIntoView({ block: 'center', inline: 'nearest' }))
        await pressWebControl(target, locator)
        await page.waitForTimeout(100)
        await inspect()
      }
      const button = (name) => page.getByRole('button', { name, exact: true })
      const cancelClaim = async (control) => {
        await press(control)
        await press(button('Cancel claim'))
      }
      const open = async (route) => { await navigateWebTarget(page, new URL(route, frontend).href); await page.getByRole('navigation', { name: 'Primary', exact: true }).waitFor() }
      const signIn = async (next, index = 0) => {
        if (!calendarYears.has(next.currentSeason.season_year)) {
          await ensureSyntheticSeasonWeeks(next.admin, next.currentSeason.season_year, 26, 'web actions', resourceOwner)
          calendarYears.add(next.currentSeason.season_year)
        }
        if (new URL(page.url()).origin === new URL(frontend).origin) await page.evaluate(() => localStorage.clear())
        await navigateWebTarget(page, new URL('/sign-in', frontend).href)
        await waitForWebAuthForm(page, 'you@example.com')
        await page.getByPlaceholder('you@example.com').fill(next.users[index].email)
        await page.locator('input[type="password"]').fill(next.password)
        await press(button('Sign In'))
        await page.waitForURL((url) => url.pathname === '/')
        const member = await db(next.admin.from('league_members').select('id').eq('league_id', next.league.id).eq('user_id', next.users[index].id).single())
        await pinWebTargetLeague(target, page, { userId: next.users[index].id, memberId: member.id, leagueName: next.league.name })
      }
      const check = async (name, run) => {
        if (process.env.E2E_WEB_ACTION_CASE && !process.env.E2E_WEB_ACTION_CASE.split(',').includes(name)) return
        const release = await fetch(new URL('/release-provenance.json', frontend)).then((response) => response.json())
        const start = api.length
        const result = { target: target.id, viewport: page.viewportSize(), engine: target.engine, simulatedStandalone: target.standalone, simulatedInsets: target.insets, release: release.commitSha, name, status: 'FAIL', error: null, detail: null, api: [] }
        try { await signIn(fixture); result.detail = await run(); await inspect(); result.status = 'PASS'; await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true }) }
        catch (error) { result.error = error instanceof Error ? error.message : String(error); await page.screenshot({ path: path.join(dir, `${name}-failure.png`) }).catch(() => {}); await writeFile(path.join(dir, `${name}-failure.txt`), await page.locator('body').innerText().catch(() => 'Unavailable')); await writeFile(path.join(dir, `${name}-failure-roles.txt`), await page.locator('body').ariaSnapshot().catch(() => 'Unavailable')) }
        results.push(result)
        result.api = api.slice(start)
        await writeFile(path.join(dir, 'panels.json'), `${JSON.stringify(panels, null, 2)}\n`)
        await writeFile(path.join(artifactDir, 'actions.json'), `${JSON.stringify(results, null, 2)}\n`)
        console.log(JSON.stringify(result))
      }
      const showHeldUpdate = async () => {
        await page.evaluate(() => window.dispatchEvent(new Event('pancake-pwa-reload', { cancelable: true })))
        const notice = page.locator('#pancake-update-notice')
        // DOM insertion precedes the first ResizeObserver delivery that extends the scroll range.
        await notice.evaluate(node => new Promise(resolve => {
          const observer = new ResizeObserver(() => { observer.disconnect(); resolve(true) })
          observer.observe(node)
        }))
        return notice
      }
      const tradeScroller = (field) => {
        let node = field.parentElement
        while (node && getComputedStyle(node).overflowY !== 'auto') node = node.parentElement
        if (!node) throw new Error('Missing trade editor scroller')
        return node
      }
      try {
        await check('trade-terms-during-update', async () => {
          await open(`/propose-trade?recipientMemberId=${fixture.recipient.id}`)
          const note = page.getByTestId('trade-notes-input')
          const expiration = page.getByLabel('Trade offer expiration in days', { exact: true })
          const message = 'Could you include a second-round pick?'
          await note.fill(message)
          await note.blur()
          await waitForWebTargetReads(page)
          const editor = await expiration.evaluateHandle(tradeScroller)
          const atEnd = async () => {
            await editor.evaluate(node => { node.scrollTop = node.scrollHeight })
            return expiration.evaluate(field => field.getBoundingClientRect().bottom)
          }
          // The held notice used to intercept the last field even at the editor's scroll limit.
          const before = await atEnd()
          const notice = await showHeldUpdate()
          assert.equal(await notice.getByRole('button').isDisabled(), true)
          assert.equal(await expiration.evaluate(field => field.getBoundingClientRect().bottom), before, 'Showing the notice moved the draft')
          const bottom = await atEnd()
          const banner = await notice.boundingBox()
          assert.ok(banner && bottom <= banner.y, 'The whole expiration field must scroll above the update notice')
          const box = await expiration.boundingBox()
          assert.ok(box && box.y >= 0)
          const x = box.x + box.width / 2, y = box.y + box.height / 2
          if (target.mobile) await page.touchscreen.tap(x, y)
          else await page.mouse.click(x, y)
          assert.ok(await expiration.evaluate(field => document.activeElement === field))
          assert.equal(await note.inputValue(), message)
        })
        await check('league-retry-during-update', async () => {
          await open(`/propose-trade?recipientMemberId=${fixture.recipient.id}`)
          const note = page.getByTestId('trade-notes-input')
          const message = 'Is your 2028 pick available?'
          await note.fill(message)
          await note.blur()
          const memberships = '**/rest/v1/league_members?**'
          const warning = page.getByRole('status').filter({ hasText: 'League access could not be checked' })
          const retry = warning.getByRole('button')
          const expiration = page.getByLabel('Trade offer expiration in days', { exact: true })
          const editor = await expiration.evaluateHandle(tradeScroller)
          try {
            await page.route(memberships, route => {
              const request = route.request()
              const query = new URL(request.url()).searchParams
              if (request.method() !== 'GET' || !query.get('select')?.includes('league_members_league_id_fkey')) return route.continue()
              return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, json: { message: 'League service unavailable' } })
            })
            await context.setOffline(true)
            await page.getByText('Offline · showing saved data').waitFor()
            await context.setOffline(false)
            await retry.waitFor()
            assert.equal(await page.locator('#pancake-update-notice').count(), 0)
            await editor.evaluate(node => { node.scrollTop = node.scrollHeight })
            const bottom = await expiration.evaluate(field => field.getBoundingClientRect().bottom)
            const outage = await warning.boundingBox()
            assert.ok(outage && bottom <= outage.y, 'League Retry alone must not cover the last field')
            const notice = await showHeldUpdate()
            const [access, update] = await Promise.all([retry.boundingBox(), notice.boundingBox()])
            assert.ok(access && update && update.y + update.height <= access.y, 'Reload must not intercept league Retry')
          } finally {
            await context.setOffline(false)
            await page.unroute(memberships)
          }
          const limit = await editor.evaluate((node) => { node.scrollTop = node.scrollHeight; return node.scrollTop })
          const position = () => expiration.evaluate(field => field.getBoundingClientRect().top)
          const before = await position()
          await pressWebControl(target, retry)
          await retry.waitFor({ state: 'hidden' })
          assert.equal(await position(), before, 'Clearing Retry must not move the field under the next tap')
          assert.equal(await note.inputValue(), message)
          if (limit > 0) {
            await editor.evaluate(node => { node.scrollTop = 0 })
            await page.waitForFunction(({ node, limit }) => node.scrollHeight - node.clientHeight < limit, { node: editor, limit })
          }
        })
        await check('avatar-upload', async () => {
          await open('/profile')
          await wait(async () => await button('Edit').isEnabled())
          const chooser = page.waitForEvent('filechooser')
          await press(button('Change profile photo'))
          const picker = await chooser
          await page.waitForTimeout(100)
          const pickerBusy = await button('Change profile photo').isDisabled()
          await picker.setFiles(path.join(root, 'assets/images/icon.png'))
          let avatar = null
          await wait(async () => { avatar = (await db(fixture.admin.from('profiles').select('avatar_url').eq('id', fixture.users[0].id).single())).avatar_url; return Boolean(avatar) })
          assert.equal(new URL(avatar).hostname, '127.0.0.1')
          assert.equal((await fetch(avatar)).status, 200)
          await reloadWebTarget(page)
          await button('Change profile photo').waitFor()
          assert.equal(pickerBusy, true, 'Photo control must stay busy while its picker is open')
        })
        await check('league-switch-form', async () => {
          const name = `Web pair ${target.id} ${Date.now()}`
          const select = async (name) => {
            await open('/')
            await press(button('Switch league'))
            await press(button(`Switch to ${name}`))
            await wait(async () => (await button('Switch league').textContent()).includes(name))
            await open('/profile')
          }
          try {
            await open('/create-league')
            await page.getByRole('textbox', { name: 'League name', exact: true }).fill(name)
            await page.getByRole('textbox', { name: 'Your team name', exact: true }).fill(fixture.proposer.team_name)
            await press(button('Create league'))
            await button('Done').waitFor()
            const league = await db(fixture.admin.from('leagues').select('id').eq('name', name).single())
            extra.registerLeague(league.id)
            await press(button('Done'))
            await open('/profile')
            await select(fixture.league.name)
            await wait(async () => await button('Edit').isEnabled())
            await press(button('Edit'))
            await page.getByRole('textbox', { name: 'Team name', exact: true }).fill('Unsaved first league name')
            await select(name)
            await wait(async () => await button('Edit').isEnabled())
            await press(button('Edit'))
            assert.equal(new URL(page.url()).pathname, '/profile')
            const shown = await page.getByRole('textbox', { name: 'Team name', exact: true }).inputValue()
            await press(button('Save'))
            await page.getByText('Saved', { exact: true }).first().waitFor()
            const member = await db(fixture.admin.from('league_members').select('team_name').eq('league_id', league.id).eq('user_id', fixture.users[0].id).single())
            assert.equal(member.team_name, fixture.proposer.team_name, 'Switching must not save the former league draft into the selected team')
            assert.equal(shown, fixture.proposer.team_name)
          } finally {
            await open('/profile')
            await select(fixture.league.name)
          }
        })
        await check('waiver-edit-reorder-cancel', async () => {
          await db(fixture.admin.from('leagues').update({ waiver_mode: 'faab', faab_starting_budget: 100, roster_size: 2 }).eq('id', fixture.league.id))
          const balances = await db(fixture.admin.from('faab_balances').select('id').eq('member_id', fixture.proposer.id).eq('league_season_id', fixture.currentSeason.id))
          if (balances.length) await db(fixture.admin.from('faab_balances').update({ balance: 100 }).eq('id', balances[0].id))
          else await db(fixture.admin.from('faab_balances').insert({ league_id: fixture.league.id, league_season_id: fixture.currentSeason.id, member_id: fixture.proposer.id, balance: 100 }))
          const [spare, first, second, reserve] = await findAvailablePlayers(fixture.admin, fixture.league.id, fixture.currentSeason.id, target.mobile ? 4 : 3, fixture.registerCreatedPlayer, { createOnly: true })
          const players = [first, second]
          const slot = { league_id: fixture.league.id, league_season_id: fixture.currentSeason.id, member_id: fixture.proposer.id, acquired_via: 'draft' }
          await db(fixture.admin.from('roster_players').insert({ ...slot, player_id: spare.id }))
          if (target.mobile) {
            await db(fixture.admin.from('players').update({ injury_status: 'Out' }).eq('id', reserve.id))
            await db(fixture.admin.from('roster_players').insert({ ...slot, player_id: reserve.id, is_on_ir: true }))
          }
          const drops = [fixture.proposerPlayer, spare]
          await db(fixture.admin.from('waiver_wire_log').insert(players.map((player) => ({ league_id: fixture.league.id, league_season_id: fixture.currentSeason.id, player_id: player.id, clears_at: new Date(Date.now() + 172800000).toISOString() }))))
          const claims = () => db(fixture.admin.from('waiver_claims').select('id,player_id,status,bid_amount,claim_order,drop_player_id,process_date').eq('league_id', fixture.league.id).eq('member_id', fixture.proposer.id).order('claim_order').order('submitted_at').order('id'))
          const roster = () => db(fixture.admin.from('roster_players').select('id,player_id').eq('league_id', fixture.league.id).eq('member_id', fixture.proposer.id).order('id'))
          const beforeRoster = await roster()
          const claimOrder = (rows) => rows.map(({ player_id, drop_player_id, claim_order, bid_amount }) => ({
            player: players.findIndex(player => player.id === player_id) + 1,
            drop: drops.findIndex(player => player.id === drop_player_id) + 1,
            order: claim_order, bid: bid_amount,
          }))
          const balance = async () => (await db(fixture.admin.from('faab_balances').select('balance').eq('member_id', fixture.proposer.id).eq('league_season_id', fixture.currentSeason.id).single())).balance
          for (const [index, player] of players.entries()) {
            await open(`/claim-player?playerId=${player.id}`)
            await page.getByText('Your active roster is full. Without a drop, this claim goes through only if a spot opens before it processes.', { exact: true }).waitFor()
            if (target.mobile && index === 0) await checkRefusedReserveDrop(page, reserve.display_name, player.display_name)
            await page.getByRole('textbox', { name: 'FAAB bid amount', exact: true }).fill(String(index + 2))
            await submitWebClaim(button, press, drops, index)
            await wait(async () => (await claims()).filter((row) => row.status === 'pending').length === index + 1)
          }
          assert.deepEqual(await roster(), beforeRoster, 'Submitting a claim cannot transfer or drop a player')
          assert.equal(await balance(), 100)
          const submitted = await claims()
          assert.ok(submitted.every(row => row.status === 'pending' && row.process_date))
          assert.deepEqual(claimOrder(submitted), [
            { player: 1, drop: 1, order: 1, bid: 2 }, { player: 2, drop: 2, order: 2, bid: 3 },
          ])
          await open('/players')
          await press(page.getByRole('tab', { name: 'Waivers', exact: true }))
          await page.getByText('Pending claims (2)', { exact: true }).waitFor()
          await page.getByText('Available FAAB', { exact: true }).locator('..').getByText('$100', { exact: true }).waitFor()
          await press(button(`Edit claim and drop for ${players[0].display_name}`))
          await page.getByRole('textbox', { name: 'FAAB bid amount', exact: true }).fill('101')
          await press(button('Save waiver claim'))
          await page.getByText('Your bid cannot exceed your available FAAB balance.', { exact: true }).waitFor()
          assert.deepEqual(await claims(), submitted, 'Rejected edits must preserve the saved claims')
          await press(button('Dismiss').last())
          await page.getByRole('textbox', { name: 'FAAB bid amount', exact: true }).fill('9')
          await press(button('Save waiver claim'))
          await wait(async () => (await claims()).find((row) => row.player_id === players[0].id)?.bid_amount === 9)
          await open('/players?section=waivers')
          await page.getByRole('textbox', { name: `Bid for ${players[1].display_name}`, exact: true }).fill('9')
          await press(button(`Save bid for ${players[1].display_name}`))
          await wait(async () => (await claims()).find((row) => row.player_id === players[1].id)?.bid_amount === 9)
          const beforeMove = claimOrder(await claims())
          assert.deepEqual(beforeMove, claimOrder(submitted).map(row => ({ ...row, bid: 9 })))
          await page.screenshot({ path: path.join(dir, 'waiver-before-move.png') })
          await press(button(`Move ${players[1].display_name} claim up`))
          await wait(async () => (await claims()).filter((row) => row.status === 'pending')[0]?.player_id === players[1].id)
          const afterMove = claimOrder(await claims())
          assert.deepEqual(afterMove, [{ player: 2, drop: 2, order: 1, bid: 9 }, { player: 1, drop: 1, order: 2, bid: 9 }])
          await page.screenshot({ path: path.join(dir, 'waiver-after-move.png') })
          for (const player of players) {
            await cancelClaim(button(`Cancel claim for ${player.display_name}`))
            await wait(async () => (await claims()).find((row) => row.player_id === player.id)?.status === 'cancelled')
          }
          await page.getByText('No pending claims or recent results.', { exact: true }).waitFor()
          assert.deepEqual(await roster(), beforeRoster, 'Edits and cancellations cannot transfer or drop a player')
          assert.equal(await balance(), 100, 'Cancelled claims cannot spend FAAB')
          return { entry: 'Players → Waivers', submitted: submitted.length, editedThroughClaimForm: true, invalidBidRejected: true, inlineBidSaved: true, equalBidsReordered: true, beforeMove, afterMove, cancelled: 2, rosterUnchanged: true, balance: 100 }
        })
        await check('roster-claim-cancellation-pending', async () => {
          const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true, includeFuturePicks: false })
          await signIn(fixture)
          const players = await findAvailablePlayers(fixture.admin, fixture.league.id, fixture.currentSeason.id, 2, fixture.registerCreatedPlayer, { createOnly: true })
          const claims = () => db(fixture.admin.from('waiver_claims').select('id,player_id,status').eq('league_id', fixture.league.id).eq('member_id', fixture.proposer.id))
          for (const [index, player] of players.entries()) {
            await open(`/claim-player?playerId=${player.id}`)
            // A second roster read can disable Submit between WebKit's actionability check and pointerdown.
            await page.getByText(player.display_name, { exact: true }).waitFor()
            await waitForWebTargetReads(page)
            await press(button('Submit waiver claim'))
            await wait(async () => (await claims()).filter(row => row.status === 'pending').length === index + 1)
          }
          const first = (await claims()).find(row => row.player_id === players[0].id)
          assert.ok(first)
          await open('/roster?claims=1')
          const secondCancel = button(`Cancel claim for ${players[1].display_name}`)
          await secondCancel.waitFor()
          const pattern = `**/functions/v1/api/waivers/claims/${first.id}/cancel`
          let release = () => {}
          const gate = new Promise(resolve => { release = () => resolve(null) })
          let requests = 0
          let committed = false
          let complete = () => {}
          const completion = new Promise(resolve => { complete = () => resolve(null) })
          await page.route(pattern, async route => {
            if (route.request().method() !== 'POST') return route.continue()
            requests += 1
            try {
              const response = await route.fetch()
              assert.equal(response.status(), 200)
              committed = true
              await gate
              await route.fulfill({ response })
            } finally { complete() }
          })
          try {
            await cancelClaim(button(`Cancel claim for ${players[0].display_name}`))
            await wait(async () => committed)
            assert.equal((await claims()).find(row => row.id === first.id)?.status, 'cancelled')
            assert.equal(await secondCancel.isDisabled(), true, 'Every claim cancel control must show the pending cancellation guard')
            release()
            await wait(async () => await secondCancel.isEnabled())
            await cancelClaim(secondCancel)
            await wait(async () => (await claims()).find(row => row.player_id === players[1].id)?.status === 'cancelled')
            assert.equal(requests, 1)
            return { firstCommittedWhileResponsePending: true, otherCancelDisabled: true, secondCancelSucceeded: true, firstRequests: requests }
          } finally {
            release()
            if (requests) await completion
            await page.unroute(pattern)
          }
        })
        await auditWebDraftActions({ check, env, season, page, press, button, open, signIn, db, wait, inspect })
        await auditWebCommissionerActions({ check, env, season, page, press, button, open, signIn, db, wait, inspect })
        await auditWebPlayerActions({ check, env, season, target, page, press, button, open, signIn, db, wait, inspect,
          capture: (name) => page.screenshot({ path: path.join(dir, `${name}.png`), scale: 'css' }) })
        await auditWebPanelActions({ check, env, season, target, page, press, button, open, signIn, db, wait, inspect })
        await auditWebInviteActions({ check, env, season, page, press, button, open, signIn, db, wait })
        await auditWebMockActions({ check, env, season, page, press, button, open, signIn, db, wait, inspect })
        await auditWebAuthActions({ check, env, season, page, press, button, open, signIn, db, wait })
        await auditWebNotificationActions({ check, env, season, target, page, press, button, open, signIn, db, wait })
      } finally {
        await context.close()
        await browser.close()
        await fixture.admin.storage.from('avatars').remove([`${fixture.users[0].id}/avatar.png`])
        await extra.dispose()
        await fixture.dispose()
      }
    })
  }
  assert.ok(results.length, 'Action filters must select a case and target')
  const report = { serviceWorkers: 'blocked for action request gates; checked separately by the default matrix', status: results.every((result) => result.status === 'PASS') ? 'PASS' : 'FAIL', targets: results, artifactDir, season }
  await writeFile(path.join(artifactDir, 'actions.json'), `${JSON.stringify(report, null, 2)}\n`)
  await writeFile(path.join(artifactDir, 'actions.md'), ['# Web actions', '', 'Playwright emulation. Permission and delivery simulations are identified per case.', '', '| Target | Action | Result |', '| --- | --- | --- |', ...results.map((row) => `| ${row.target} | ${row.name} | ${row.status} |`), ''].join('\n'))
  return report
}
