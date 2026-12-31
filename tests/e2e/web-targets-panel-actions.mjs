import { webRookieClass } from './web-targets-action-calendar.mjs'
import { reloadWebTarget } from './web-targets-browser.mjs'
import assert from 'node:assert/strict'
import { confirmTradeAcceptance } from './confirm-trade-acceptance.mjs'
import { setupTradeGameplayFixture, createFixtureResourceOwner, findAvailablePlayers } from './trade-fixture.mjs'

const easternOffset = (day) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'longOffset' })
  .formatToParts(new Date(`${day}T12:00:00Z`)).find((part) => part.type === 'timeZoneName').value.replace('GMT', '')

async function checkRosterStatTargets(page, names) {
  const viewport = page.viewportSize()
  try {
    for (const width of [1366, 1440]) {
      await page.setViewportSize({ ...viewport, width })
      await page.getByText('GP', { exact: true }).waitFor()
      for (const name of names) {
        const player = page.getByRole('button', { name: `Open ${name}`, exact: true })
        await player.scrollIntoViewIfNeeded()
        // The last two stats are right-aligned beside IR or Activate and More. The row center misses overlaps.
        const cells = player.locator(':scope > span')
        assert.equal(await cells.count(), 10)
        for (const [index, stat] of [[8, 'TO'], [9, 'GP']]) {
          const point = await cells.nth(index).evaluate(cell => {
            const { right, top, height } = cell.getBoundingClientRect()
            const x = right - 2, y = top + height / 2
            const owner = document.elementFromPoint(x, y)?.closest('button')
            return { x, y, owner: owner?.getAttribute('aria-label') }
          })
          assert.equal(point.owner, `Open ${name}`, `${width}px ${stat} belongs to ${point.owner}`)
          await page.mouse.click(point.x, point.y)
          const preview = page.getByRole('dialog', { name, exact: true })
          await preview.waitFor()
          await page.keyboard.press('Escape')
          await preview.waitFor({ state: 'hidden' })
        }
      }
    }
  } finally {
    await page.setViewportSize(viewport)
  }
}

export async function auditWebPanelActions({ check, env, season, target, page, press, button, open, signIn, db, wait, inspect }) {
  await check('scoreboard-scheduled-live-final', async () => {
    const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true, includeFuturePicks: false })
    const resources = createFixtureResourceOwner(fixture.admin)
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
    const year = fixture.currentSeason.season_year - 1
    const weeks = await db(fixture.admin.from('season_weeks').select('week_number,week_start,week_end').eq('season_year', year))
    let week = weeks.find((row) => row.week_start <= today && row.week_end >= today)
    if (!week) {
      const start = new Date(`${today}T12:00:00Z`)
      start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7)
      const end = new Date(start)
      end.setUTCDate(end.getUTCDate() + 6)
      week = { week_number: Math.max(0, ...weeks.map((row) => row.week_number)) + 1, week_start: start.toISOString().slice(0, 10), week_end: end.toISOString().slice(0, 10) }
      await db(fixture.admin.from('season_weeks').insert({ season_year: year, ...week }))
      resources.registerCleanup('scoreboard owned week', () => db(fixture.admin.from('season_weeks').delete().eq('season_year', year).eq('week_number', week.week_number)))
    }
    await db(fixture.admin.from('league_seasons').update({ season_year: year }).eq('id', fixture.currentSeason.id))
    await db(fixture.admin.from('matchups').insert({ league_id: fixture.league.id, league_season_id: fixture.currentSeason.id,
      week_number: week.week_number, home_member_id: fixture.proposer.id, away_member_id: fixture.recipient.id }))
    const game = await db(fixture.admin.from('nba_games').insert({ nba_game_id: `002${String(year - 1).slice(-2)}${Math.floor(Math.random() * 80000 + 10000)}`,
      season_year: year, game_date: today, week_number: week.week_number, home_team: 'BOS', away_team: 'NYK',
      game_time: `${today}T22:30:00${easternOffset(today)}`, status: 'Scheduled', game_status_text: '10:30 pm ET', home_score: 0, away_score: 0 }).select('id').single())
    resources.registerCleanup('scoreboard owned game', async () => {
      await db(fixture.admin.from('player_game_stats').delete().eq('game_id', game.id))
      await db(fixture.admin.from('nba_games').delete().eq('id', game.id))
    })
    await db(fixture.admin.from('players').update({ nba_team: 'BOS' }).eq('id', fixture.proposerPlayer.id))
    await db(fixture.admin.from('players').update({ nba_team: 'NYK' }).eq('id', fixture.recipientPlayer.id))
    await db(fixture.admin.from('weekly_lineups').insert([[fixture.proposer, fixture.proposerPlayer], [fixture.recipient, fixture.recipientPlayer]].map(([member, player]) => ({
      league_id: fixture.league.id, league_season_id: fixture.currentSeason.id, member_id: member.id, player_id: player.id, week_number: week.week_number, game_date: today, slot_type: 'PG' }))))
    await signIn(fixture)
    await open('/')
    const seen = []
    const player = fixture.proposerPlayer.display_name
    const line = button(`Open ${player} player profile`).getByTestId('matchup-game-line')
    const points = button(`Score breakdown for ${player}`)
    const read = async (state, expectedLine, expectedPoints) => {
      await line.waitFor()
      await wait(async () => await line.getAttribute('aria-label') === expectedLine && (await points.innerText()).trim() === expectedPoints)
      await line.scrollIntoViewIfNeeded()
      seen.push({ state, line: await line.getAttribute('aria-label'), points: (await points.innerText()).trim() })
    }
    await read('Scheduled', 'BOS vs NYK 7:30 PM', '-')
    await db(fixture.admin.from('nba_games').update({ status: 'InProgress', game_status_text: 'Q3 5:12', home_score: 65, away_score: 61 }).eq('id', game.id))
    await db(fixture.admin.from('player_game_stats').insert({ game_id: game.id, game_date: today, player_id: fixture.proposerPlayer.id, season_year: year,
      minutes_played: 20, points: 20, rebounds: 0, assists: 0, steals: 0, blocks: 0, turnovers: 0 }))
    await reloadWebTarget(page)
    // No live source reports this made-up game, so Home must say the time is unavailable instead of trusting the stored text.
    await read('InProgress', 'BOS vs NYK, game time unavailable', '20')
    await db(fixture.admin.from('nba_games').update({ status: 'Final', game_status_text: 'Final', home_score: 99, away_score: 96 }).eq('id', game.id))
    await db(fixture.admin.from('player_game_stats').update({ minutes_played: 34, points: 31 }).eq('game_id', game.id).eq('player_id', fixture.proposerPlayer.id))
    await reloadWebTarget(page)
    await read('Final', 'BOS vs NYK Final', '31')
    return { leagueId: fixture.league.id, gameId: game.id, seen, fixture: 'Owned synthetic game and league season; real clock, API, and database' }
  })
  await check('resolve-recovered-ir-and-full-roster-add', async () => {
    const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true, includeFuturePicks: false })
    const [recovered, incoming] = await findAvailablePlayers(fixture.admin, fixture.league.id, fixture.currentSeason.id, 2, fixture.registerCreatedPlayer, { createOnly: true })
    await db(fixture.admin.from('leagues').update({ roster_size: 1, ir_slots: 1, waiver_mode: 'faab', faab_starting_budget: 100 }).eq('id', fixture.league.id))
    await db(fixture.admin.from('players').update({ injury_status: 'Out' }).eq('id', recovered.id))
    await db(fixture.admin.from('roster_players').insert({ league_id: fixture.league.id, league_season_id: fixture.currentSeason.id,
      member_id: fixture.proposer.id, player_id: recovered.id, acquired_via: 'draft', is_on_ir: true }))
    await db(fixture.admin.from('players').update({ injury_status: null }).eq('id', recovered.id))
    await signIn(fixture)
    await open('/players')
    await page.getByRole('textbox', { name: 'Search players', exact: true }).fill(incoming.display_name)
    const roster = () => db(fixture.admin.from('roster_players').select('player_id,is_on_ir').eq('league_id', fixture.league.id).eq('member_id', fixture.proposer.id).order('player_id'))
    const beforeCancel = await roster()
    await press(button(`Claim ${incoming.display_name}`))
    const resolution = page.getByRole('dialog', { name: 'Resolve roster', exact: true })
    await resolution.waitFor()
    await press(resolution.locator('[id^="sheet-"][tabindex="-1"]').getByRole('button', { name: 'Close', exact: true }))
    await resolution.waitFor({ state: 'hidden' })
    assert.deepEqual(await roster(), beforeCancel)
    await press(button(`Claim ${incoming.display_name}`))
    await press(button(`Activate ${recovered.display_name}`))
    const drop = page.getByRole('dialog', { name: 'Drop to activate', exact: true })
    await drop.waitFor()
    await inspect()
    await press(drop.getByRole('button', { name: `Drop ${fixture.proposerPlayer.display_name}`, exact: true }))
    const question = page.getByText(`Drop ${fixture.proposerPlayer.display_name} to activate ${recovered.display_name}?`, { exact: true })
    await question.waitFor()
    // At 200% zoom on a 568 × 320 phone, the buttons can fit while both player names are out of reach.
    const viewport = page.viewportSize()
    try {
      await page.setViewportSize({ width: 284, height: 160 })
      await question.scrollIntoViewIfNeeded()
      const rect = await question.boundingBox()
      assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= page.viewportSize().height, 'The complete drop question must be reachable')
    } finally {
      await page.setViewportSize(viewport)
    }
    await press(button('Drop'))
    await wait(async () => (await roster()).find((row) => row.player_id === recovered.id)?.is_on_ir === false)
    await wait(async () => !(await roster()).some((row) => row.player_id === fixture.proposerPlayer.id))
    await page.waitForURL((url) => url.pathname === '/claim-player')
    const balance = () => db(fixture.admin.from('faab_balances').select('balance').eq('member_id', fixture.proposer.id).eq('league_season_id', fixture.currentSeason.id).single())
    const claims = () => db(fixture.admin.from('waiver_claims').select('id,status,bid_amount,drop_player_id,process_date').eq('league_id', fixture.league.id).eq('player_id', incoming.id))
    const beforeRoster = await roster()
    const beforeBalance = await balance()
    assert.equal(beforeBalance.balance, 100)
    await press(button(`Select ${recovered.display_name} to drop`))
    await page.getByRole('textbox', { name: 'FAAB bid amount', exact: true }).fill('7')
    await inspect()
    await press(button('Submit waiver claim'))
    await wait(async () => (await claims()).length === 1)
    const claim = (await claims())[0]
    assert.equal(claim.status, 'pending')
    assert.equal(claim.bid_amount, 7)
    assert.equal(claim.drop_player_id, recovered.id)
    const runOffset = easternOffset(claim.process_date)
    assert.ok(Date.parse(`${claim.process_date}T03:00:00${runOffset}`) > Date.now())
    assert.deepEqual(await roster(), beforeRoster)
    assert.deepEqual(await balance(), beforeBalance)
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
    assert.equal(await db(fixture.admin.rpc('count_due_waiver_claims', { p_process_date: today })), 0)
    assert.deepEqual(await db(fixture.admin.from('waiver_wire_log').select('id').neq('league_id', fixture.league.id).is('cleared_at', null).lt('clears_at', new Date().toISOString())), [])
    const processClaims = async () => {
      const response = await fetch(`${env.supabaseUrl}/functions/v1/process-waivers`, {
        method: 'POST', headers: { apikey: env.serviceRoleKey, authorization: `Bearer ${env.serviceRoleKey}`, 'x-internal-function-token': process.env.PANCAKE_EDGE_INTERNAL_TOKEN },
        signal: AbortSignal.timeout(30000),
      })
      const result = await response.json()
      assert.equal(response.status, 200, JSON.stringify(result))
      return result
    }
    await processClaims()
    assert.equal((await claims())[0].status, 'pending')
    assert.deepEqual(await roster(), beforeRoster)
    assert.deepEqual(await balance(), beforeBalance)
    const dueDate = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
    await db(fixture.admin.from('waiver_claims').update({ process_date: dueDate }).eq('id', claim.id))
    assert.equal(await db(fixture.admin.rpc('count_due_waiver_claims', { p_process_date: today })), 1)
    await processClaims()
    assert.equal((await claims())[0].status, 'succeeded')
    assert.deepEqual((await roster()).map((row) => row.player_id), [incoming.id])
    assert.equal((await balance()).balance, 93)
    await processClaims()
    assert.equal((await balance()).balance, 93)
    assert.equal((await db(fixture.admin.from('roster_transactions').select('id').eq('league_id', fixture.league.id).eq('player_id', incoming.id).eq('transaction_type', 'waiver_add'))).length, 1)
    return { leagueId: fixture.league.id, cancelledWithoutMutation: true, recoveredIrActivated: true, scheduledClaim: claim.id,
      noEarlyOwnershipDropOrDebit: true, actualWorkerAward: true, repeatedWorkerDidNotDebitAgain: true,
      timingFixture: 'Only the owned claim process date moves into the past after the real worker leaves its future claim pending.' }
  })
  await check('activation-overflow-cancel-ir-and-drop', async () => {
    const outcomes = []
    for (const [source, freeAction] of [['ir', 'drop'], ['taxi', 'ir']]) {
      const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true, includeFuturePicks: false })
      const [incoming] = await findAvailablePlayers(fixture.admin, fixture.league.id, fixture.currentSeason.id, 1, fixture.registerCreatedPlayer, { createOnly: true })
      await db(fixture.admin.from('leagues').update({ roster_size: 1, ir_slots: 2, taxi_slots: 1 }).eq('id', fixture.league.id))
      await db(fixture.admin.from('lineup_slot_templates').delete().eq('league_id', fixture.league.id))
      await db(fixture.admin.from('lineup_slot_templates').insert({ league_id: fixture.league.id, slot_type: 'PG', slot_count: 1 }))
      await db(fixture.admin.from('players').update({ injury_status: 'Out', years_exp: 0, nba_draft_number: 1 }).in('id', [incoming.id, fixture.proposerPlayer.id]))
      if (source === 'ir') {
        await db(fixture.admin.from('roster_players').insert({ league_id: fixture.league.id, league_season_id: fixture.currentSeason.id,
          member_id: fixture.proposer.id, player_id: incoming.id, acquired_via: 'draft', is_on_ir: true }))
      } else {
        const [pick] = await webRookieClass(fixture, db, 1)
        await db(fixture.admin.from('players').update(pick).eq('id', incoming.id))
        await db(fixture.admin.from('leagues').update({ status: 'offseason' }).eq('id', fixture.league.id))
        await db(fixture.admin.from('draft_picks').insert([fixture.proposer, fixture.recipient].map((member) => ({ league_id: fixture.league.id,
          season_year: fixture.currentSeason.season_year - 1, round: 1, original_owner_id: member.id, current_owner_id: fixture.proposer.id }))))
        const draft = await db(fixture.admin.rpc('start_rookie_draft_atomic', { p_league_id: fixture.league.id, p_rounds: 1, p_pick_timer_seconds: 3600 }))
        await db(fixture.admin.rpc('make_snake_pick_atomic', { p_draft_id: draft.id, p_member_id: fixture.proposer.id, p_player_id: incoming.id, p_to_taxi: true }))
        await db(fixture.admin.rpc('stop_draft_atomic', { p_draft_id: draft.id, p_actor_user_id: fixture.users[0].id }))
        await db(fixture.admin.from('leagues').update({ status: 'active' }).eq('id', fixture.league.id))
      }
      await signIn(fixture)
      await open('/roster')
      if (source === 'ir' && target.viewport.width === 1440) {
        await checkRosterStatTargets(page, [fixture.proposerPlayer.display_name, incoming.display_name])
      }
      const show = () => press(button(`Activate ${incoming.display_name}`))
      const roster = () => db(fixture.admin.from('roster_players').select('player_id,is_on_ir,is_on_taxi').eq('league_id', fixture.league.id).eq('member_id', fixture.proposer.id).order('player_id'))
      const beforeCancel = await roster()
      await show()
      const dialog = page.getByRole('dialog', { name: 'Active roster full', exact: true })
      await dialog.waitFor()
      await inspect()
      await press(dialog.getByRole('button', { name: 'Cancel', exact: true }))
      await dialog.waitFor({ state: 'hidden' })
      assert.deepEqual(await roster(), beforeCancel)
      await show()
      await press(dialog.getByRole('button', { name: `${freeAction === 'ir' ? 'Move' : 'Drop'} ${fixture.proposerPlayer.display_name}${freeAction === 'ir' ? ' to IR' : ''}`, exact: true }))
      await press(button(freeAction === 'ir' ? 'Move and activate' : 'Drop and activate'))
      await dialog.waitFor({ state: 'hidden' })
      await wait(async () => (await roster()).find((row) => row.player_id === incoming.id)?.[source === 'ir' ? 'is_on_ir' : 'is_on_taxi'] === false)
      const outgoing = (await roster()).find((row) => row.player_id === fixture.proposerPlayer.id)
      if (freeAction === 'ir') assert.equal(outgoing?.is_on_ir, true)
      else assert.equal(outgoing, undefined)
      outcomes.push({ source, freeAction, cancelledWithoutMutation: true, activated: true })
    }
    return outcomes
  })
  await check('trade-block-player-pick-and-note', async () => {
    const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true })
    const [taxiPlayer] = await findAvailablePlayers(fixture.admin, fixture.league.id, fixture.currentSeason.id, 1, fixture.registerCreatedPlayer, { createOnly: true })
    const [rookie] = await webRookieClass(fixture, db, 1)
    await db(fixture.admin.from('players').update({ ...rookie, injury_status: 'Out' }).eq('id', taxiPlayer.id))
    await db(fixture.admin.from('leagues').update({ status: 'offseason', taxi_slots: 1, allow_inactive_trades: true }).eq('id', fixture.league.id))
    await db(fixture.admin.from('draft_picks').insert([fixture.proposer, fixture.recipient].map((member) => ({ league_id: fixture.league.id,
      season_year: fixture.currentSeason.season_year - 1, round: 1, original_owner_id: member.id, current_owner_id: fixture.proposer.id }))))
    const draft = await db(fixture.admin.rpc('start_rookie_draft_atomic', { p_league_id: fixture.league.id, p_rounds: 1, p_pick_timer_seconds: 3600 }))
    await db(fixture.admin.rpc('make_snake_pick_atomic', { p_draft_id: draft.id, p_member_id: fixture.proposer.id, p_player_id: taxiPlayer.id, p_to_taxi: true }))
    await db(fixture.admin.rpc('stop_draft_atomic', { p_draft_id: draft.id, p_actor_user_id: fixture.users[0].id }))
    await db(fixture.admin.from('leagues').update({ status: 'active' }).eq('id', fixture.league.id))
    const rows = () => db(fixture.admin.from('trade_block_items').select('id,player_id,pick_id,note').eq('league_id', fixture.league.id).eq('member_id', fixture.proposer.id))
    await signIn(fixture)
    await open('/trades')
    await press(page.getByRole('tab', { name: 'Block', exact: true }))
    await press(button(`List ${fixture.proposerPlayer.display_name} on trade block`))
    await wait(async () => (await rows()).some((row) => row.player_id === fixture.proposerPlayer.id))
    await button(`List ${fixture.proposerPlayer.display_name} on trade block`).waitFor({ state: 'hidden' })
    await button(`Remove ${fixture.proposerPlayer.display_name} from trade block`).waitFor()
    const pick = (await db(fixture.admin.from('draft_picks').select('id,season_year,round').eq('league_id', fixture.league.id).eq('current_owner_id', fixture.proposer.id).eq('original_owner_id', fixture.proposer.id).gt('season_year', fixture.currentSeason.season_year).order('season_year').order('round').limit(1)))[0]
    const listPick = `List ${pick.season_year} Round ${pick.round} pick on trade block`
    const listedPick = page.waitForResponse((response) => response.url().endsWith('/api/trades/block') && response.request().method() === 'POST')
    await press(button(listPick))
    const pickResponse = await listedPick
    assert.equal(pickResponse.request().postDataJSON().pickId, pick.id, `Visible ${listPick} must submit its own pick identity`)
    await wait(async () => (await rows()).some((row) => row.pick_id === pick.id))
    const note = `Saved scouting note ${fixture.runId}`
    await press(button(`Edit trade block note for ${fixture.proposerPlayer.display_name}`))
    const noteInput = page.getByRole('textbox', { name: `Trade block note for ${fixture.proposerPlayer.display_name}`, exact: true })
    await noteInput.fill(note)
    await inspect()
    await button('Save note').focus()
    await page.keyboard.press('Enter')
    await wait(async () => (await rows()).find((row) => row.player_id === fixture.proposerPlayer.id)?.note === note)
    await reloadWebTarget(page)
    await press(page.getByRole('tab', { name: 'Block', exact: true }))
    const listing = player => button(`View ${player.display_name} stats`)
    await listing(fixture.proposerPlayer).getByText(`${fixture.proposer.team_name} · Active · “${note}”`, { exact: true }).waitFor()
    await press(button(`List ${taxiPlayer.display_name} on trade block`))
    await wait(async () => (await rows()).some((row) => row.player_id === taxiPlayer.id))
    const listingId = (await rows()).find((row) => row.player_id === taxiPlayer.id).id
    const locationRow = () => db(fixture.admin.from('roster_players').select('id,is_on_ir,is_on_taxi').eq('league_id', fixture.league.id).eq('player_id', taxiPlayer.id).maybeSingle())
    const verifyLocation = async (location) => {
      await open('/trades')
      await press(page.getByRole('tab', { name: 'Block', exact: true }))
      await listing(taxiPlayer).getByText(`${fixture.proposer.team_name} · ${location}`, { exact: true }).waitFor()
      assert.equal((await rows()).find((row) => row.player_id === taxiPlayer.id)?.id, listingId)
    }
    await verifyLocation('TAXI')
    await open('/roster')
    await press(button(`Activate ${taxiPlayer.display_name}`))
    await press(button('Confirm'))
    await wait(async () => (await locationRow())?.is_on_taxi === false)
    await verifyLocation('Active')
    await open('/roster')
    await press(button(`Open ${taxiPlayer.display_name}`))
    await press(button('Move to IR'))
    await press(button('Confirm'))
    await wait(async () => (await locationRow())?.is_on_ir === true)
    await verifyLocation('IR')
    await open('/roster')
    await press(button(`Open ${taxiPlayer.display_name}`))
    await press(button('Activate from IR'))
    await press(button('Confirm'))
    await wait(async () => (await locationRow())?.is_on_ir === false)
    await verifyLocation('Active')
    await open('/roster')
    await press(button(`Open ${taxiPlayer.display_name}`))
    await press(button(`Drop ${taxiPlayer.display_name}`))
    await press(button('Drop'))
    await wait(async () => await locationRow() === null)
    await wait(async () => !(await rows()).some((row) => row.player_id === taxiPlayer.id))
    await open('/trades')
    await press(page.getByRole('tab', { name: 'Block', exact: true }))
    assert.equal(await button(`Remove ${taxiPlayer.display_name} from trade block`).count(), 0)
    await signIn(fixture, 1)
    await open('/trades')
    await press(page.getByRole('tab', { name: 'Block', exact: true }))
    await press(button(`Offer for ${fixture.proposerPlayer.display_name}`))
    await page.waitForURL((url) => url.pathname === '/propose-trade')
    assert.equal(new URL(page.url()).searchParams.get('recipientMemberId'), fixture.proposer.id)
    assert.equal(new URL(page.url()).searchParams.get('requestPlayerId'), fixture.proposerPlayer.id)
    await listing(fixture.proposerPlayer).getByText(`From ${fixture.proposer.team_name}`, { exact: true }).waitFor()
    await button(`Remove ${fixture.proposerPlayer.display_name} from trade`).waitFor()
    await signIn(fixture)
    await open('/trades')
    await press(page.getByRole('tab', { name: 'Block', exact: true }))
    await press(button(`Remove ${fixture.proposerPlayer.display_name} from trade block`))
    await wait(async () => !(await rows()).some((row) => row.player_id === fixture.proposerPlayer.id))
    const removePick = page.getByRole('button', { name: /^Remove .* pick from trade block$/ })
    await press(removePick)
    await wait(async () => (await rows()).length === 0)
    await reloadWebTarget(page)
    await press(page.getByRole('tab', { name: 'Block', exact: true }))
    await button(`List ${fixture.proposerPlayer.display_name} on trade block`).waitFor()
    return { leagueId: fixture.league.id, playerAndPickAddedAndRemoved: true, noteEditedAndPersisted: true, keyboardSave: true, listingRetainedAcrossTaxiActiveIrMoves: true, ownershipLossRemovedListing: true }
  })
  await check('trade-history-next-page', async () => {
    const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true, includeFuturePicks: false })
    // A closed offer without a saved quote cannot be revalued. Keep the last page's trade accepted and unsettled.
    const now = Date.now()
    const trades = await db(fixture.admin.from('trades').insert(Array.from({ length: 41 }, (_, index) => ({
      league_id: fixture.league.id, league_season_id: fixture.currentSeason.id, proposer_member_id: fixture.proposer.id,
      recipient_member_id: fixture.recipient.id, status: index === 40 ? 'accepted' : 'rejected', notes: `History entry ${index + 1} ${fixture.runId}`,
      proposed_at: new Date(now - index * 1000).toISOString(),
      accepted_at: index === 40 ? new Date(now).toISOString() : null,
      veto_window_expires_at: index === 40 ? new Date(now + 86400000).toISOString() : null,
    }))).select('id,proposed_at,accepted_at'))
    await db(fixture.admin.from('trade_participants').insert(trades.flatMap((trade) => [fixture.proposer, fixture.recipient].map((member, index) => ({
      trade_id: trade.id, member_id: member.id, league_id: fixture.league.id, proposed_at: trade.proposed_at, is_initiator: index === 0, sort_order: index,
      accepted_at: index === 0 ? trade.proposed_at : trade.accepted_at,
    })))))
    await db(fixture.admin.from('trade_items').insert(trades.flatMap((trade) => [
      { trade_id: trade.id, league_id: fixture.league.id, side: 'proposer', player_id: fixture.proposerPlayer.id, from_member_id: fixture.proposer.id, to_member_id: fixture.recipient.id },
      { trade_id: trade.id, league_id: fixture.league.id, side: 'recipient', player_id: fixture.recipientPlayer.id, from_member_id: fixture.recipient.id, to_member_id: fixture.proposer.id },
    ])))
    // History opens without rejected offers. Selecting them must page through the stored proposals in order.
    const ordered = trades.sort((a, b) => Date.parse(b.proposed_at) - Date.parse(a.proposed_at))
    const pages = []
    const capture = async response => {
      if (!response.url().endsWith('/rpc/view_trades') || response.request().method() !== 'POST') return
      const request = response.request().postDataJSON()
      if (request.p_league_id !== fixture.league.id || request.p_params.tab !== 'history') return
      const data = await response.json()
      pages.push({ cursor: request.p_params.cursor ?? null, ids: data.trades.map(row => row.id) })
    }
    page.on('response', capture)
    try {
      await signIn(fixture)
      await open('/trades')
      await press(page.getByRole('tab', { name: 'History', exact: true }))
      const cards = page.locator('[data-testid^="trade-details-"]')
      const last = ordered.at(-1).id
      await cards.first().waitFor()
      assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.id)), [`trade-details-${last}`])
      assert.deepEqual(pages.map(page => page.ids), [[last]])
      await press(button('Completed + Accepted'))
      await press(button('Rejected'))
      await press(button('Done'))
      for (let index = 9; index < ordered.length; index += 10) {
        await page.getByTestId(`trade-details-${ordered[index].id}`).scrollIntoViewIfNeeded()
      }
      await page.getByTestId(`trade-analyze-${last}`).waitFor()
      assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.id)), ordered.map(row => `trade-details-${row.id}`))
      assert.deepEqual(pages.slice(1).map(page => [Boolean(page.cursor), page.ids.length]),
        [[false, 10], [true, 10], [true, 10], [true, 10], [true, 1]])
      await press(page.getByTestId(`trade-details-${last}`))
      await press(button('Revalue this trade with current inputs'))
      await button('Back to trades').waitFor()
      await page.getByLabel('Dynasty trade analysis', { exact: true }).waitFor()
      assert.equal((await db(fixture.admin.from('trades').select('id').eq('league_id', fixture.league.id))).length, 41)
      return { leagueId: fixture.league.id, pageSize: 10, total: 41, pages }
    } finally { page.off('response', capture) }
  })
  await check('trade-receive-player-into-taxi', async () => {
    const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true, includeFuturePicks: false })
    await db(fixture.admin.from('leagues').update({ taxi_slots: 1, trade_veto_mode: 'disabled' }).eq('id', fixture.league.id))
    await db(fixture.admin.from('players').update({ years_exp: 0, nba_draft_number: 1 }).in('id', [fixture.proposerPlayer.id, fixture.recipientPlayer.id]))
    const trade = await db(fixture.admin.from('trades').insert({ league_id: fixture.league.id, league_season_id: fixture.currentSeason.id,
      proposer_member_id: fixture.proposer.id, recipient_member_id: fixture.recipient.id, status: 'pending', notes: 'Owned taxi destination offer' }).select('id').single())
    await db(fixture.admin.from('trade_participants').insert([fixture.proposer, fixture.recipient].map((member, index) => ({
      trade_id: trade.id, league_id: fixture.league.id, member_id: member.id, sort_order: index, is_initiator: index === 0,
      accepted_at: index === 0 ? new Date().toISOString() : null,
    }))))
    await db(fixture.admin.from('trade_items').insert([
      { trade_id: trade.id, side: 'proposer', player_id: fixture.proposerPlayer.id, from_member_id: fixture.proposer.id, to_member_id: fixture.recipient.id },
      { trade_id: trade.id, side: 'recipient', player_id: fixture.recipientPlayer.id, from_member_id: fixture.recipient.id, to_member_id: fixture.proposer.id },
    ]))
    await signIn(fixture, 1)
    await open('/trades')
    await press(page.getByTestId(`trade-details-${trade.id}`))
    await press(button(`Accept trade with ${fixture.proposer.team_name}`).last())
    const review = page.getByTestId('trade-legality-screen')
    const choice = review.getByRole('radio', { name: `${fixture.proposerPlayer.display_name}: taxi`, exact: true })
    await press(choice)
    await wait(async () => await choice.isChecked() && await review.getByTestId('trade-confirm-accept').isEnabled())
    await review.getByText('Valid roster', { exact: true }).waitFor()
    const destination = async () => (await db(fixture.admin.from('trade_items').select('to_taxi').eq('trade_id', trade.id)
      .eq('player_id', fixture.proposerPlayer.id).single())).to_taxi
    assert.equal(await destination(), false, 'The unconfirmed roster plan must remain a draft')
    const status = async () => (await db(fixture.admin.from('trades').select('status').eq('id', trade.id).single())).status
    const incoming = () => db(fixture.admin.from('roster_players').select('member_id,is_on_taxi').eq('league_id', fixture.league.id)
      .eq('player_id', fixture.proposerPlayer.id).single())
    assert.equal(await status(), 'pending')
    const before = await incoming()
    assert.equal(before.member_id, fixture.proposer.id)
    assert.equal(before.is_on_taxi, false)
    await confirmTradeAcceptance({ page, press })
    await wait(async () => await status() === 'accepted')
    assert.equal(await destination(), true, 'Acceptance must persist the selected taxi destination')
    assert.deepEqual(await incoming(), before, 'Only settlement transfers ownership')
    // Acceptance queues settlement. Run the worker's operation for just this trade, with no clock change.
    await db(fixture.admin.rpc('complete_accepted_trade_atomic', { p_trade_id: trade.id }))
    assert.equal(await status(), 'completed')
    const after = await incoming()
    assert.equal(after.member_id, fixture.recipient.id)
    assert.equal(after.is_on_taxi, true)
    const sent = await db(fixture.admin.from('roster_players').select('member_id,is_on_taxi').eq('league_id', fixture.league.id).eq('player_id', fixture.recipientPlayer.id).single())
    assert.equal(sent.member_id, fixture.proposer.id)
    assert.equal(sent.is_on_taxi, false)
    return { leagueId: fixture.league.id, destinationSavedOnAcceptance: true, noEarlyOwnershipMove: true,
      settlement: 'complete_accepted_trade_atomic for the accepted offer only', receivedIntoTaxi: true, outgoingSettled: true }
  })
  await check('home-breakdown-and-auto-set-controls', async () => {
    const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true, includeFuturePicks: false })
    // The database closes yesterday's lineup at midnight Eastern, regardless of the league's display zone.
    const timeZone = 'America/New_York'
    await db(fixture.admin.from('leagues').update({ timezone: timeZone, roster_size: 2 }).eq('id', fixture.league.id))
    // Bench is a preference, not a veto: two eligible guards must compete for one open starting slot.
    const [guard] = await findAvailablePlayers(fixture.admin, fixture.league.id, fixture.currentSeason.id, 1, fixture.registerCreatedPlayer, { createOnly: true })
    await db(fixture.admin.from('lineup_slot_templates').delete().eq('league_id', fixture.league.id))
    await db(fixture.admin.from('lineup_slot_templates').insert(['PG', 'BE'].map(slot_type => ({ league_id: fixture.league.id, slot_type, slot_count: 1 }))))
    await db(fixture.admin.from('players').update({ nba_team: 'ZZZ' }).in('id', [fixture.proposerPlayer.id, guard.id]))
    await db(fixture.admin.from('roster_players').insert({ league_id: fixture.league.id, league_season_id: fixture.currentSeason.id,
      member_id: fixture.proposer.id, player_id: guard.id, acquired_via: 'draft' }))
    await signIn(fixture)
    const today = new Date().toLocaleDateString('en-CA', { timeZone })
    const week = await db(fixture.admin.from('season_weeks').select('week_number').eq('season_year', fixture.currentSeason.season_year)
      .lte('week_start', today).gte('week_end', today).single())
    await db(fixture.admin.from('matchups').insert({ league_id: fixture.league.id, league_season_id: fixture.currentSeason.id,
      week_number: week.week_number, home_member_id: fixture.proposer.id, away_member_id: fixture.recipient.id }))
    const game = await db(fixture.admin.from('nba_games').insert({ nba_game_id: `pin-${fixture.runId}`, season_year: fixture.currentSeason.season_year,
      game_date: today, week_number: week.week_number, home_team: 'ZZZ', away_team: 'ZZY', status: 'Scheduled',
      game_time: `${today}T23:59:59${easternOffset(today)}` }).select('id').single())
    createFixtureResourceOwner(fixture.admin).registerCleanup('lineup pin game', () => db(fixture.admin.from('nba_games').delete().eq('id', game.id)))
    await db(fixture.admin.from('weekly_lineups').insert({ league_id: fixture.league.id, league_season_id: fixture.currentSeason.id,
      member_id: fixture.proposer.id, player_id: fixture.proposerPlayer.id, week_number: week.week_number, game_date: today, slot_type: 'PG' }))
    await open('/')
    await press(button(`Score breakdown for ${fixture.proposerPlayer.display_name}`).first())
    const breakdown = page.getByRole('dialog', { name: /slot · Score breakdown$/ })
    await breakdown.getByLabel('Scoring rules', { exact: true }).waitFor()
    await breakdown.getByText('Points', { exact: true }).waitFor()
    assert.equal(await breakdown.getByRole('table', { name: 'Points by stat', exact: true }).count(), 0)
    await inspect()
    await press(breakdown.locator('[id^="sheet-"][tabindex="-1"]').getByRole('button', { name: 'Close', exact: true }))
    await breakdown.waitFor({ state: 'hidden' })
    await open('/roster')
    await press(button('Edit lineup and pins'))
    await page.waitForURL((url) => url.pathname === '/lineup')
    const name = guard.display_name
    const forPlayer = (query) => db(query.eq('league_season_id', fixture.currentSeason.id).eq('member_id', fixture.proposer.id)
      .eq('player_id', guard.id).eq('game_date', today).maybeSingle())
    const saved = async () => (await forPlayer(fixture.admin.from('lineup_player_pins').select('pin')))?.pin ?? null
    const option = (pin) => page.getByRole('radio', { name: pin ? `Pin ${name} to ${pin}` : `Set ${name} to Auto`, exact: true })
    const trigger = (label) => button(`Lineup pin for ${name}: ${label}`)
    const stored = []
    await button(`Bench ${name}`).waitFor()
    assert.equal(await saved(), null)
    let previous = 'Auto'
    for (const label of ['Start', 'Auto', 'Bench', 'Auto']) {
      const pin = label === 'Auto' ? null : label.toLowerCase()
      if (target.mobile) await press(trigger(previous))
      // A saved preference alone does not mean it is safe to interrupt the subsequent lineup update.
      const [update] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/league/lineup/auto-set-season') && response.request().method() === 'POST'),
        press(option(pin)),
      ])
      assert.equal(update.status(), 200)
      assert.deepEqual(update.request().postDataJSON().dates, [today])
      assert.deepEqual((await update.json()).results, [{ date: today, status: 'optimized' }])
      assert.equal(await saved(), pin)
      await reloadWebTarget(page)
      if (target.mobile) await trigger(label).waitFor()
      else await wait(async () => await option(pin).isChecked())
      const slot = (await forPlayer(fixture.admin.from('weekly_lineups').select('slot_type')))?.slot_type ?? null
      if (pin === 'start') assert.equal(slot, 'PG', 'Start must move the bench guard into the starting slot')
      if (pin === 'bench') assert.ok(!slot || slot === 'BE', 'Bench must yield the starting slot to the other guard')
      await button(`${slot === 'PG' ? 'PG' : 'Bench'} ${name}`).waitFor()
      assert.equal(await saved(), pin)
      stored.push({ chosen: label, pin, slot, shownAfterReload: true })
      previous = label
    }
    return { leagueId: fixture.league.id, breakdown: 'rules shown before any stats exist', breakdownClosed: true, manualNavigation: true, stored }
  })
  await check('league-activity-paging-and-copy', async () => {
    const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true, includeFuturePicks: false })
    await db(fixture.admin.from('roster_transactions').insert(Array.from({ length: 61 }, (_, index) => ({
      league_id: fixture.league.id, league_season_id: fixture.currentSeason.id, member_id: fixture.proposer.id,
      player_id: fixture.proposerPlayer.id, transaction_type: 'fa_add', occurred_at: new Date(Date.now() - index * 1000).toISOString(),
    }))))
    const stored = await db(fixture.admin.from('roster_transactions').select('id').eq('league_id', fixture.league.id))
    assert.equal(stored.length, 61)
    const pages = []
    const received = []
    await signIn(fixture)
    const moves = page.getByText(`${fixture.proposer.team_name} (you)`, { exact: true })
    const more = button('Load more league activity')
    for (const offset of [0, 20, 40, 60]) {
      const [response] = await Promise.all([
        page.waitForResponse((response) => {
          if (!response.url().endsWith('/rpc/view_league') || response.request().method() !== 'POST') return false
          const sent = response.request().postDataJSON()
          return sent?.p_league_id === fixture.league.id && sent.p_params?.tab === 'history' && (sent.p_params.offset ?? 0) === offset
        }),
        offset ? press(more) : open('/league?tab=history'),
      ])
      const { rows } = await response.json()
      assert.equal(rows.length, Math.min(20, stored.length - offset))
      received.push(...rows.map(row => row.id))
      pages.push({ offset, count: rows.length })
      await wait(async () => await moves.count() === received.length)
    }
    await more.waitFor({ state: 'hidden' })
    assert.deepEqual(received.sort(), stored.map(row => row.id).sort(), 'Each stored move must arrive once')
    await page.addInitScript(() => {
      Reflect.set(window, '__auditClipboard', [])
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => Reflect.get(window, '__auditClipboard').push(text) } })
    })
    await open('/league?tab=settings')
    await press(button('Copy invite code'))
    await page.getByText('Copied', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => Reflect.get(window, '__auditClipboard')), [fixture.league.invite_code])
    return { leagueId: fixture.league.id, pages, storedMoves: stored.length, rowsShown: received.length, copiedCode: true, clipboard: 'Simulated clipboard permission and storage; actual copied text is asserted' }
  })
  await check('dynasty-source-retry-and-news-link', async () => {
    const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true, includeFuturePicks: false })
    const resources = createFixtureResourceOwner(fixture.admin)
    const title = `Owned news ${fixture.runId}`
    const url = new URL(`/audit-news-${fixture.runId}`, env.frontendUrl).href
    const news = await db(fixture.admin.from('dynasty_news').insert({ title, summary: 'Browser audit news', source: 'Local fixture', url,
      player_id: fixture.proposerPlayer.id, published_at: new Date(Date.now() + 60000).toISOString() }).select('id').single())
    resources.registerCleanup('owned news', () => db(fixture.admin.from('dynasty_news').delete().eq('id', news.id)))
    const pattern = '**/rpc/get_dynasty_forecast_inputs'
    await signIn(fixture)
    await page.route(pattern, async (route) => {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST,OPTIONS' }
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      if (await page.evaluate(() => Reflect.get(window, '__rankingsRetried'))) return route.continue()
      return route.fulfill({ status: 503, headers, json: { message: 'Local audit source failure' } })
    })
    try {
      await open('/players?section=rankings')
      const failure = page.getByText('Rankings could not load', { exact: true })
      await failure.waitFor()
      // Keep automatic refreshes failing until the user actually presses Retry.
      await page.evaluate(() => document.addEventListener('click', event => {
        if (event.isTrusted && event.target instanceof Element && event.target.closest('[aria-label="Retry rankings"]')) {
          Reflect.set(window, '__rankingsRetried', true)
        }
      }, true))
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/rpc/get_dynasty_forecast_inputs') && response.request().method() === 'POST' && response.ok()),
        press(button('Retry rankings')),
      ])
      assert.ok((await response.json()).length > 0)
      await failure.waitFor({ state: 'hidden' })
    } finally { await page.unroute(pattern) }
    for (const name of ['3-Year Points', 'Rookies & Picks', '5-Year Points']) await press(page.getByRole('tab', { name, exact: true }))
    const query = page.getByRole('textbox', { name: 'Search dynasty rankings', exact: true })
    await query.fill('No such dynasty audit player')
    await page.getByText('No ranked players match "No such dynasty audit player".', { exact: true }).waitFor()
    await press(button('Clear search'))
    assert.equal(await query.inputValue(), '')
    await open('/players?section=news')
    await press(page.getByRole('tab', { name: /^My players/ }))
    const link = page.getByRole('link', { name: title, exact: true })
    await link.waitFor()
    await page.context().route(url, (route) => route.fulfill({ contentType: 'text/html', body: '<main>Local news destination</main>' }))
    try {
      const popup = page.waitForEvent('popup')
      await press(link)
      const destination = await popup
      try {
        await destination.waitForURL(url)
        await destination.getByText('Local news destination', { exact: true }).waitFor()
      } finally { await destination.close() }
    } finally { await page.context().unroute(url) }
    return { leagueId: fixture.league.id, failedSource: 'Simulated local 503; retry uses the actual local database', rankingViews: 3,
      paging: 'Rankings load a bounded list; no paging action exists', ownedNewsLink: true, destination: 'Loopback fixture; no external site is opened' }
  })
}
