import assert from 'node:assert/strict'
import { setupTradeGameplayFixture, createFixtureResourceOwner } from './trade-fixture.mjs'

export async function auditWebPlayerActions({ check, env, season, target, page, press, button, open, signIn, db, wait, inspect, capture }) {
  await check('player-game-and-history-pages', async () => {
    const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true, includeFuturePicks: false })
    const resources = createFixtureResourceOwner(fixture.admin)
    const year = fixture.currentSeason.season_year
    let ids
    do {
      const offset = Math.floor(Math.random() * 89_000) + 1000
      ids = Array.from({ length: 32 }, (_, index) => `002${String(year - (index === 31 ? 2 : 1)).slice(-2)}${String(offset + index).padStart(5, '0')}`)
    } while ((await db(fixture.admin.from('nba_games').select('id').in('nba_game_id', ids))).length)
    const games = await db(fixture.admin.from('nba_games').insert(ids.map((nba_game_id, index) => ({
      nba_game_id, season_year: index === 31 ? year - 1 : year,
      game_date: new Date(Date.UTC(year - (index === 31 ? 2 : 1), 10, index === 31 ? 1 : index + 1)).toISOString().slice(0, 10),
      week_number: 1, home_team: 'BOS', away_team: 'NYK', status: 'Final',
    }))).select('id,game_date,season_year'))
    resources.registerCleanup('player paging games', async () => {
      await db(fixture.admin.from('player_game_stats').delete().eq('player_id', fixture.proposerPlayer.id).in('game_id', games.map((game) => game.id)))
      await db(fixture.admin.from('nba_games').delete().in('id', games.map((game) => game.id)))
      await db(fixture.admin.rpc('refresh_player_search_caches'))
    })
    const stored = await db(fixture.admin.from('player_game_stats').insert(games.map((game, index) => ({
      game_id: game.id, game_date: game.game_date, player_id: fixture.proposerPlayer.id, season_year: game.season_year,
      week_number: 1, points: index + 100, minutes_played: 30, rebounds: 5, assists: 5, did_not_play: false,
    }))).select('season_year,game_date,points'))
    await wait(async () => {
      await db(fixture.admin.rpc('refresh_player_search_caches'))
      const seasons = await db(fixture.admin.from('mv_player_season_averages').select('season_year')
        .eq('player_id', fixture.proposerPlayer.id).in('season_year', [year, year - 1]))
      return seasons.some(row => row.season_year === year) && seasons.some(row => row.season_year === year - 1)
    })
    await db(fixture.admin.from('roster_transactions').insert(Array.from({ length: 41 }, (_, index) => ({
      league_id: fixture.league.id, league_season_id: fixture.currentSeason.id, member_id: fixture.proposer.id,
      player_id: fixture.proposerPlayer.id, transaction_type: 'fa_add', occurred_at: new Date(Date.now() - index * 1000).toISOString(),
    }))))
    await signIn(fixture)
    await open(`/player/${fixture.proposerPlayer.id}`)
    const log = page.getByTestId('recent-games-table')
    const rows = () => log.getByText('NYK @ BOS', { exact: true }).count()
    const readSeason = async (seasonYear) => {
      const rendered = await log.locator('[data-testid^="game-log-row-"]').evaluateAll(nodes => nodes.map(node => ({
        text: node.innerText.replace(/\s+/g, ' ').trim(),
        date: node.firstElementChild.textContent.trim(),
        // Fantasy points are optional; the PTS cell always follows MIN.
        points: node.querySelector('[data-testid^="game-minutes-"] + span').textContent.trim(),
      })))
      const expected = stored.filter(row => row.season_year === seasonYear).sort((a, b) => b.game_date.localeCompare(a.game_date))
        .map(row => ({ date: new Date(`${row.game_date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }), points: String(row.points) }))
      const text = rendered.map(row => row.text)
      assert.equal(new Set(text).size, text.length, `Duplicate game in ${seasonYear}`)
      assert.deepEqual(rendered.map(({ date, points }) => ({ date, points })), expected, `Stored dates and points for ${seasonYear}`)
      return { seasonYear, stored: expected, text }
    }
    const more = button('Load more games')
    const end = page.getByText('All games shown.', { exact: true })
    const sections = []
    const exerciseSection = async (name, checkOpen) => {
      const toggle = button(name)
      const expanded = () => toggle.getAttribute('aria-expanded')
      assert.equal(await expanded(), 'false', `${name} must start collapsed`)
      await press(toggle)
      assert.equal(await expanded(), 'true', `${name} must expand`)
      await checkOpen()
      await press(toggle)
      assert.equal(await expanded(), 'false', `${name} must collapse again`)
      sections.push(name)
    }
    const checkPage = async (count) => {
      await wait(async () => await rows() === count)
      if (count < 31) {
        await more.waitFor()
        assert.equal(await end.count(), 0, `Game log ended after only ${count} games`)
      } else {
        await end.waitFor()
        assert.equal(await more.count(), 0)
      }
    }
    const loadSeason = async (returning = false) => {
      await checkPage(15)
      if (returning) await capture('season-return')
      await press(more)
      await checkPage(30)
      await press(more)
      await checkPage(31)
      return [15, 30, 31]
    }
    const preview = target.mobile ? 10 : 12
    await wait(async () => await rows() === preview)
    assert.equal(await end.count(), 0)
    await exerciseSection('Game log', () => checkPage(15))
    await wait(async () => await rows() === preview)
    await press(button('Show all games'))
    const gamePages = await loadSeason()
    const before = await readSeason(year)
    const seasonSelect = page.getByRole('combobox', { name: 'Season', exact: true })
    await seasonSelect.waitFor()
    assert.equal(await seasonSelect.count(), 1, 'The fixture must render exactly one Season select')
    assert.equal(await seasonSelect.inputValue(), String(year))
    const selects = [await seasonSelect.evaluate(node => ({ label: node.getAttribute('aria-label'), font: parseFloat(getComputedStyle(node).fontSize) }))]
    assert.ok(selects[0].font >= 16, `${selects[0].label}: ${selects[0].font}px select can cause iPhone focus zoom`)
    await seasonSelect.selectOption(String(year - 1))
    await wait(async () => await seasonSelect.inputValue() === String(year - 1) && await rows() === 1)
    await end.waitFor()
    const previous = await readSeason(year - 1)
    await seasonSelect.selectOption(String(year))
    await wait(async () => await seasonSelect.inputValue() === String(year))
    const returnPages = await loadSeason(true)
    const after = await readSeason(year)
    assert.deepEqual(after.text, before.text, 'Returning to the season must restore each full game row in its original order')
    const emptyNews = page.getByText('No recent news.', { exact: true })
    await exerciseSection('News', () => emptyNews.waitFor())
    await emptyNews.waitFor({ state: 'hidden' })
    const transactions = page.getByText('Added', { exact: true }).locator('..').getByText(fixture.proposer.team_name, { exact: true })
    await exerciseSection('League history', async () => {
      await wait(async () => await transactions.count() === 20)
      for (const count of [40, 41]) {
        await press(button('Load More'))
        await wait(async () => await transactions.count() === count)
      }
      assert.equal(await button('Load More').count(), 0)
    })
    assert.equal(await transactions.count(), 0)
    await inspect()
    return { leagueId: fixture.league.id, gamePages: [preview, ...gamePages], transactionPages: [20, 40, 41], exhausted: true, selects,
      seasonChanges: [year - 1, year], returnPages, sections, before, previous, returnedRows: after.text }
  })
  if (!target.mobile) await check('player-stat-columns', async () => {
    const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true, includeFuturePicks: false })
    await db(fixture.admin.from('leagues').update({ taxi_slots: 2 }).eq('id', fixture.league.id))
    const players = await db(fixture.admin.from('players').insert([
      { first_name: 'Cooper', last_name: 'Flagg', nba_team: 'DAL', status: 'Active', position: 'PF', eligible_positions: ['PF'],
        birthdate: '2006-12-21', draft_status: 'drafted', draft_year: 2025, draft_round: 1, draft_overall_pick: 1, years_exp: 1, career_regular_season_games: 42 },
      { first_name: 'Devin', last_name: 'Booker', nba_team: 'PHX', status: 'Active', position: 'SG', eligible_positions: ['SG'],
        birthdate: '1996-10-30', draft_status: 'drafted', draft_year: 2015, draft_round: 1, draft_overall_pick: 13, years_exp: 11, career_regular_season_games: 740 },
    ]).select('id,display_name'))
    for (const player of players) fixture.registerCreatedPlayer(player.id)
    await db(fixture.admin.from('waiver_wire_log').insert(players.map(player => ({
      league_id: fixture.league.id, league_season_id: fixture.currentSeason.id, player_id: player.id, clears_at: new Date(Date.now() + 86400000).toISOString(),
    }))))
    await signIn(fixture)
    await open('/players')
    const headings = page.getByRole('button', { name: /^Sort by / })
    for (const [filter, option] of [['Availability: Free agents', 'On waivers'], ['Draft Age: All', 'Before 19']]) {
      await press(button('Show filters'))
      await press(button(filter))
      await press(button(option))
      await press(button('Show 2 filtered players'))
      if (option === 'Before 19') await page.getByText('Drafted before 19', { exact: true }).waitFor()
      await button('Open Cooper Flagg').getByTestId('player-eligibility-tags').waitFor()
      await button('Open Devin Booker').waitFor()
      assert.equal(await button('Open Devin Booker').getByTestId('player-eligibility-tags').count(), 0)
      // The desktop headings and values share a right edge even when a taxi count is present.
      const columns = await headings.evaluateAll(nodes => nodes.map(node => ({ label: node.textContent.trim().split(' ')[0], right: node.getBoundingClientRect().right })))
      assert.equal(columns.length, 10)
      for (const player of players) {
        const row = button(`Open ${player.display_name}`)
        for (const { label, right } of columns) {
          const edge = await row.getByTestId(`player-stat-${label}`).evaluate(cell => cell.getBoundingClientRect().right)
          assert.ok(Math.abs(edge - right) < 1, `${option}: ${player.display_name} ${label} ends at ${edge}, heading at ${right}`)
        }
      }
    }
    return { players: players.length, filters: ['On waivers', 'Before 19'] }
  })
  await check('player-filter-sheets-and-clear', async () => {
    const fixture = await setupTradeGameplayFixture(env, season, { isolatedPlayers: true, includeFuturePicks: false })
    await signIn(fixture)
    await open('/players')
    await page.getByRole('textbox', { name: 'Search players', exact: true }).fill(fixture.proposerPlayer.display_name)
    const filters = page.getByRole('dialog', { name: 'Filters', exact: true })
    const close = filters.locator('[id^="sheet-"][tabindex="-1"]').getByRole('button', { name: 'Close', exact: true })
    await press(button('Show filters'))
    assert.equal(await filters.isVisible(), true, 'One tap must leave the filter sheet open')
    await press(close)
    await filters.waitFor({ state: 'hidden' })
    await press(button('Show filters'))
    assert.equal(await filters.isVisible(), true, 'The filter sheet must also stay open when reopened')
    const selected = []
    for (const label of ['Availability', 'Position', 'Health', 'Game today', 'Experience', 'Season', 'Sort']) {
      const trigger = filters.getByRole('button', { name: new RegExp(`^${label}:`) })
      await press(trigger)
      const dialog = page.getByRole('dialog', { name: label, exact: true })
      await wait(async () => await dialog.getByRole('button').count() > 2)
      const choices = []
      for (const option of await dialog.getByRole('button').all()) {
        if (await option.getAttribute('aria-label') === 'Close') continue
        const name = (await option.textContent()).trim()
        if (name && name !== 'Close') choices.push(name)
      }
      assert.ok(choices.length > 1, `${label} must expose choices`)
      await press(dialog.getByRole('button', { name: choices[1], exact: true }))
      await inspect()
      await press(trigger)
      const reopened = page.getByRole('dialog', { name: label, exact: true })
      await wait(async () => await reopened.getByRole('button', { name: choices[1], exact: true }).getAttribute('aria-pressed') === 'true')
      assert.equal(await reopened.getByRole('button', { name: choices[0], exact: true }).getAttribute('aria-pressed'), 'false')
      await press(reopened.getByRole('button', { name: choices[0], exact: true }))
      selected.push({ label, selected: choices[1], reset: choices[0] })
    }
    await press(filters.getByRole('button', { name: /^Team:/ }))
    const teams = page.getByRole('dialog', { name: 'Team', exact: true })
    const first = teams.getByRole('checkbox').first()
    await press(first)
    await wait(async () => await first.isChecked())
    await press(button('Clear teams'))
    await wait(async () => !await first.isChecked())
    await press(teams.getByRole('button', { name: 'Done', exact: true }))
    await press(filters.getByRole('button', { name: /^Position:/ }))
    await press(page.getByRole('dialog', { name: 'Position', exact: true }).getByRole('button', { name: selected.find((filter) => filter.label === 'Position').selected, exact: true }))
    await press(filters.getByRole('button', { name: /Highest first|Lowest first/ }))
    await press(filters.getByRole('button', { name: 'Clear all filters', exact: true }))
    await press(close)
    await filters.waitFor({ state: 'hidden' })
    if (!target.mobile) {
      const sort = page.getByRole('button', { name: /^Sort by / }).first()
      await press(sort)
      await press(sort)
    }
    const search = page.getByRole('textbox', { name: 'Search players', exact: true })
    await wait(async () => await search.inputValue() === '')
    await search.fill('No such player web audit')
    assert.equal(await search.inputValue(), 'No such player web audit')
    await page.getByText('No players match "No such player web audit".', { exact: true }).waitFor()
    await press(button('Clear search'))
    assert.equal(await page.getByRole('textbox', { name: 'Search players', exact: true }).inputValue(), '')
    return { leagueId: fixture.league.id, filters: selected, teamsCleared: true, searchCleared: true }
  })
}
