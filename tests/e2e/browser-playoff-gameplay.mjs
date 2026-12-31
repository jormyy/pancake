import { browserArtifactPath } from './browser-artifacts.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { createClient } from '@supabase/supabase-js'
import { resolvedEnv, requireEnv, describeEndpoint } from './env.mjs'
import { installRuntimeOverrides, normalizeBrowserErrors } from './browser-runtime-overrides.mjs'
import { clickButtonByName, createBrowser, fillSignInCredentials, listBrowserSessions } from './browser-agent.mjs'
import { createFixtureResourceOwner } from './trade-fixture.mjs'
import { isMainModule } from './is-main-module.mjs'

const { createMutationFetch } = await import(new URL('../../lib/api-client.ts', import.meta.url).href)

const ROOT = process.cwd()
const ARTIFACT_ROOT = browserArtifactPath('artifacts')
const REPORT_PATH = browserArtifactPath('e2e-browser-playoff-report.md')

const browser = createBrowser({ cwd: ROOT })

const listSessions = () => listBrowserSessions({ cwd: ROOT })

const safeName = (value) => value.replace(/[^a-zA-Z0-9._-]/g, '-')
const joinUrl = (base, pathname) => new URL(pathname, base.endsWith('/') ? base : `${base}/`).toString()

const parseEvalJson = (output) => {
  const line = output.split('\n').filter(Boolean).at(-1)
  const value = JSON.parse(line)
  return typeof value === 'string' ? JSON.parse(value) : value
}

const assertPageText = async (session, required, label) => {
  const output = await browser(session, [
    'eval',
    `(() => {
      const text = document.body?.innerText || '';
      const required = ${JSON.stringify(required)};
      return JSON.stringify({
        ok: required.every((value) => text.includes(value)),
        missing: required.filter((value) => !text.includes(value)),
        sample: text.slice(0, 1000)
      });
    })()`,
  ])
  const parsed = parseEvalJson(output)
  if (!parsed.ok) {
    throw new Error(`${label} missing page text: ${parsed.missing.join(', ')}. Sample: ${parsed.sample}`)
  }
  return parsed
}

const backendUrl = (env, pathname) => {
  const base = env.apiBaseUrl.endsWith('/') ? env.apiBaseUrl : `${env.apiBaseUrl}/`
  return new URL(pathname.replace(/^\/+/, ''), base).toString()
}

const backendAuthedJson = async (env, pathname, token, body = {}) => {
  const response = await fetch(backendUrl(env, pathname), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-request-id': globalThis.crypto.randomUUID(),
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`${pathname} returned ${response.status}${text ? `: ${text}` : ''}`)
  }
  return response.json()
}

const createConfirmedUser = async (admin, user) => {
  const { data, error } = await admin.auth.admin.createUser({
    email: user.email,
    password: user.password,
    email_confirm: true,
    user_metadata: {
      username: user.username,
      display_name: user.displayName,
    },
  })
  if (error) throw new Error(`createUser ${user.email}: ${error.message}`)
  if (!data.user) throw new Error(`createUser ${user.email}: no user returned`)
  return { ...user, id: data.user.id }
}

const signInClient = async (env, email, password) => {
  const client = createClient(env.supabaseUrl, env.anonKey, { auth: { persistSession: false }, global: { fetch: createMutationFetch(globalThis.fetch) } })
  const { data, error } = await client.auth.signInWithPassword({ email, password })
  if (error) throw new Error(`signIn ${email}: ${error.message}`)
  return { client, accessToken: data.session?.access_token }
}

const signInBrowser = async (session, env, user, password) => {
  await installRuntimeOverrides(browser, session, env, { alerts: true })
  await browser(session, ['wait', '1500'])
  await fillSignInCredentials(browser, session, user.email, password)
  await clickButtonByName(browser, session, 'Sign In')
  await browser(session, ['wait', '4000'])
}

const fetchCurrentSeason = async (admin, leagueId) => {
  const { data, error } = await admin
    .from('league_seasons')
    .select('id, season_year')
    .eq('league_id', leagueId)
    .eq('is_current', true)
    .single()
  if (error) throw new Error(`current season lookup: ${error.message}`)
  return data
}

const fetchPlayoffRows = async (admin, leagueId, leagueSeasonId, type) => {
  let query = admin
    .from('matchups')
    .select('id, week_number, matchup_type, home_member_id, away_member_id, home_points, away_points, winner_member_id, is_finalized')
    .eq('league_id', leagueId)
    .eq('league_season_id', leagueSeasonId)
    .order('week_number', { ascending: true })
    .order('created_at', { ascending: true })
  query = Array.isArray(type) ? query.in('matchup_type', type) : query.eq('matchup_type', type)
  const { data, error } = await query
  if (error) throw new Error(`playoff ${type} lookup: ${error.message}`)
  return data ?? []
}

const finalizeMatchupsWithHomeWins = async (admin, rows, label) => {
  for (const [index, row] of rows.entries()) {
    const { error } = await admin
      .from('matchups')
      .update({
        home_points: 140 - index * 3,
        away_points: 101 + index * 2,
        home_max_possible_points: 160 - index * 3,
        away_max_possible_points: 121 + index * 2,
        winner_member_id: row.home_member_id,
        is_finalized: true,
        finalized_at: new Date().toISOString(),
      })
      .eq('id', row.id)
    if (error) throw new Error(`${label} finalize ${row.id}: ${error.message}`)
  }
}

const ensurePlayoffSeasonWeeks = async (admin, resources, seasonYear, playoffStartWeek) => {
  const requiredWeeks = Array.from({ length: playoffStartWeek + 2 }, (_, index) => index + 1)
  const { data: existing, error: lookupError } = await admin
    .from('season_weeks')
    .select('week_number')
    .eq('season_year', seasonYear)
    .in('week_number', requiredWeeks)
  if (lookupError) throw new Error(`playoff season-week lookup: ${lookupError.message}`)

  const existingWeeks = new Set((existing ?? []).map((row) => row.week_number))
  const missingWeeks = requiredWeeks.filter((weekNumber) => !existingWeeks.has(weekNumber))
  if (missingWeeks.length === 0) return

  const rows = missingWeeks.map((weekNumber) => {
    const start = new Date(Date.UTC(seasonYear, 0, 1 + (weekNumber - 1) * 7))
    const end = new Date(start)
    end.setUTCDate(end.getUTCDate() + 6)
    return {
      season_year: seasonYear,
      week_number: weekNumber,
      week_start: start.toISOString().slice(0, 10),
      week_end: end.toISOString().slice(0, 10),
    }
  })
  const { error: insertError } = await admin.from('season_weeks').insert(rows)
  if (insertError) throw new Error(`playoff season-week insert: ${insertError.message}`)

  resources.registerCleanup(`playoff season weeks ${seasonYear}`, async () => {
    const { error } = await admin
      .from('season_weeks')
      .delete()
      .eq('season_year', seasonYear)
      .in('week_number', missingWeeks)
    if (error) throw new Error(error.message)
  })
}

export const setupBrowserPlayoffLeague = async (env, season) => {
  const runId = `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${process.pid}-${season}`
  const password = `Pancake-playoff-${runId}!`
  const users = Array.from({ length: 10 }, (_, index) => {
    const n = index + 1
    return {
      email: `pancake-playoff-${runId}-${n}@example.com`,
      password,
      username: `pancake_playoff_${runId}_${n}`.replace(/[^a-zA-Z0-9_]/g, '_'),
      displayName: `Pancake Playoff ${runId} #${n}`,
      teamName: `Playoff Team ${n}`,
    }
  })

  const admin = createClient(env.supabaseUrl, env.serviceRoleKey, { auth: { persistSession: false } })
  const resources = createFixtureResourceOwner(admin)
  const createdUsers = []
  for (const user of users) {
    const createdUser = await createConfirmedUser(admin, user)
    resources.registerUser(createdUser.id)
    createdUsers.push(createdUser)
  }

  const { error: profileError } = await admin.from('profiles').upsert(
    createdUsers.map((user) => ({
      id: user.id,
      username: user.username,
      display_name: user.displayName,
    })),
    { onConflict: 'id' },
  )
  if (profileError) throw new Error(`profiles upsert: ${profileError.message}`)

  const commissionerAuth = await signInClient(env, createdUsers[0].email, password)
  const { data: league, error: createError } = await commissionerAuth.client.rpc('create_league', {
    p_name: `Pancake Browser Playoff ${runId}`,
    p_team_name: createdUsers[0].teamName,
    p_auction_budget: 200,
  })
  if (createError) throw new Error(`create_league: ${createError.message}`)
  resources.registerLeague(league.id)
  if (!commissionerAuth.accessToken) throw new Error('commissioner sign-in returned no access token')

  for (const user of createdUsers.slice(1)) {
    const { client } = await signInClient(env, user.email, password)
    const { error: joinError } = await client.rpc('join_league_by_invite_code', {
      p_invite_code: league.invite_code,
      p_team_name: user.teamName,
    })
    if (joinError) throw new Error(`join league ${user.email}: ${joinError.message}`)
  }

  const currentSeason = await fetchCurrentSeason(admin, league.id)
  const { data: leagueSettings, error: settingsError } = await admin
    .from('leagues')
    .select('playoff_start_week')
    .eq('id', league.id)
    .single()
  if (settingsError) throw new Error(`league playoff settings lookup: ${settingsError.message}`)
  await ensurePlayoffSeasonWeeks(
    admin,
    resources,
    currentSeason.season_year,
    leagueSettings.playoff_start_week ?? 20,
  )
  const { data: members, error: membersError } = await admin
    .from('league_members')
    .select('id, user_id, team_name, joined_at')
    .eq('league_id', league.id)
    .order('joined_at', { ascending: true })
  if (membersError) throw new Error(`league members lookup: ${membersError.message}`)
  if ((members ?? []).length !== 10) throw new Error(`expected 10 members, got ${(members ?? []).length}`)

  // Only games before the playoff boundary count for seeding. Use the saved calendar, including skipped weeks.
  const { error: scheduleError } = await admin.rpc('replace_regular_season_matchups_atomic', {
    p_league_id: league.id,
    p_league_season_id: currentSeason.id,
  })
  if (scheduleError) throw new Error(`regular-season schedule: ${scheduleError.message}`)
  const regularSeasonRows = await fetchPlayoffRows(admin, league.id, currentSeason.id, 'regular_season')
  if (!regularSeasonRows.length) throw new Error('expected a regular season before the playoffs')
  const points = (memberId) => 140 - 3 * members.findIndex(member => member.id === memberId)
  const { error: matchupError } = await admin.from('matchups').upsert(regularSeasonRows.map(row => {
    const home = points(row.home_member_id)
    const away = points(row.away_member_id)
    return {
      ...row,
      league_id: league.id,
      league_season_id: currentSeason.id,
      home_points: home,
      away_points: away,
      home_max_possible_points: home + 20,
      away_max_possible_points: away + 20,
      winner_member_id: home > away ? row.home_member_id : row.away_member_id,
      is_finalized: true,
      finalized_at: new Date().toISOString(),
    }
  }))
  if (matchupError) throw new Error(`regular-season results: ${matchupError.message}`)

  const { error: statusError } = await admin
    .from('leagues')
    .update({ status: 'playoffs' })
    .eq('id', league.id)
  if (statusError) throw new Error(`league playoff status update: ${statusError.message}`)

  return { admin, runId, password, league, currentSeason, users: createdUsers, members,
    regularSeasonRows: regularSeasonRows.length, commissionerAccessToken: commissionerAuth.accessToken, dispose: resources.dispose }
}

const setupBrowserPlayoffFixture = async (env, season) => {
  const fixture = await setupBrowserPlayoffLeague(env, season)
  const { admin, league, currentSeason, members, users: createdUsers, commissionerAccessToken } = fixture
  await backendAuthedJson(env, '/playoffs/generate', commissionerAccessToken, { leagueId: league.id })
  const quarterfinals = await fetchPlayoffRows(admin, league.id, currentSeason.id, 'playoff_quarterfinal')
  if (quarterfinals.length !== 2) throw new Error(`expected 2 quarterfinals, got ${quarterfinals.length}`)

  let advanceBeforeFinalized = null
  let advanceBlocked = false
  try {
    await backendAuthedJson(env, '/playoffs/advance', commissionerAccessToken, { leagueId: league.id })
  } catch (error) {
    advanceBlocked = true
    advanceBeforeFinalized = error instanceof Error ? error.message : String(error)
  }
  if (!advanceBlocked) throw new Error('advance unexpectedly succeeded before quarterfinals finalized')
  if (!advanceBeforeFinalized?.includes('Quarterfinals are not yet finalized')) {
    throw new Error(`advance before quarterfinals failed for the wrong reason: ${advanceBeforeFinalized}`)
  }

  await finalizeMatchupsWithHomeWins(admin, quarterfinals, 'quarterfinal')
  await backendAuthedJson(env, '/playoffs/advance', commissionerAccessToken, { leagueId: league.id })
  const semifinals = await fetchPlayoffRows(admin, league.id, currentSeason.id, 'playoff_semifinal')
  if (semifinals.length !== 2) throw new Error(`expected 2 semifinals, got ${semifinals.length}`)

  let semifinalAdvanceBeforeFinalized = null
  let semifinalAdvanceBlocked = false
  try {
    await backendAuthedJson(env, '/playoffs/advance', commissionerAccessToken, { leagueId: league.id })
  } catch (error) {
    semifinalAdvanceBlocked = true
    semifinalAdvanceBeforeFinalized = error instanceof Error ? error.message : String(error)
  }
  if (!semifinalAdvanceBlocked) throw new Error('advance unexpectedly succeeded before semifinals finalized')
  if (!semifinalAdvanceBeforeFinalized?.includes('Semifinals are not yet finalized')) {
    throw new Error(`advance before semifinals failed for the wrong reason: ${semifinalAdvanceBeforeFinalized}`)
  }

  await finalizeMatchupsWithHomeWins(admin, semifinals, 'semifinal')
  await backendAuthedJson(env, '/playoffs/advance', commissionerAccessToken, { leagueId: league.id })
  const finals = await fetchPlayoffRows(admin, league.id, currentSeason.id, 'playoff_final')
  if (finals.length !== 1) throw new Error(`expected 1 championship matchup, got ${finals.length}`)

  await finalizeMatchupsWithHomeWins(admin, finals, 'championship')
  const final = (await fetchPlayoffRows(admin, league.id, currentSeason.id, 'playoff_final'))[0]
  if (!final?.winner_member_id) throw new Error('championship final did not persist a winner')

  const championMember = members.find((member) => member.id === final.winner_member_id)
  if (!championMember) throw new Error(`champion member ${final.winner_member_id} not found`)
  const championUser = createdUsers.find((user) => user.id === championMember.user_id)
  if (!championUser) throw new Error(`champion user ${championMember.user_id} not found`)

  return {
    ...fixture,
    quarterfinals,
    semifinals,
    final,
    championMember,
    championUser,
    advanceBeforeFinalized,
    semifinalAdvanceBeforeFinalized,
  }
}

export async function runBrowserPlayoffChampionScenario({
  season = 0,
  sessionName = undefined,
} = {}) {
  const env = resolvedEnv()
  requireEnv(env, ['supabaseUrl', 'serviceRoleKey', 'anonKey', 'apiBaseUrl'])
  const fixture = await setupBrowserPlayoffFixture(env, season)
  const sessionList = await listSessions().catch((error) => `session list unavailable: ${error.message}`)
  const session = sessionName ?? safeName(`pancake-playoff-${fixture.runId}-${process.pid}`)
  const artifactDir = path.join(ARTIFACT_ROOT, `season-${season}`, 'browser-playoff')
  await mkdir(artifactDir, { recursive: true })

  const notes = [
    `Frontend: ${describeEndpoint(env.frontendUrl)}`,
    `Session: ${session}`,
    `Champion user: ${fixture.championUser.email}`,
    sessionList,
  ]
  let debug = {}

  try {
    await signInBrowser(session, env, fixture.championUser, fixture.password)
    await browser(session, ['set', 'viewport', '390', '844'])
    await browser(session, ['open', joinUrl(env.frontendUrl, '/bracket')])
    await browser(session, ['wait', '2500'])
    await assertPageText(
      session,
      ['CHAMPION', fixture.championMember.team_name, 'SEMIFINALS', 'CHAMPIONSHIP', 'Final'],
      'playoff champion bracket',
    )
    await browser(session, ['screenshot', path.join(artifactDir, 'champion-bracket.png')], { timeout: 60_000 })

    const consoleOutput = await browser(session, ['console']).catch((error) => `console unavailable: ${error.message}`)
    const errorOutput = await browser(session, ['errors']).catch((error) => `errors unavailable: ${error.message}`)
    await writeFile(path.join(artifactDir, 'console.txt'), `${consoleOutput}\n`)
    await writeFile(path.join(artifactDir, 'errors.txt'), `${errorOutput}\n`)

    const failures = []
    if (normalizeBrowserErrors(errorOutput)) failures.push(`browser errors present; see ${path.relative(ROOT, path.join(artifactDir, 'errors.txt'))}`)
    const report = {
      status: failures.length === 0 ? 'PASS' : 'FAIL',
      season,
      artifactDir,
      fixture: {
        runId: fixture.runId,
        leagueId: fixture.league.id,
        leagueSeasonId: fixture.currentSeason.id,
        championMemberId: fixture.championMember.id,
        championTeamName: fixture.championMember.team_name,
        finalMatchupId: fixture.final.id,
      },
      checks: {
        regularSeasonRows: fixture.regularSeasonRows,
        quarterfinals: fixture.quarterfinals.length,
        semifinals: fixture.semifinals.length,
        advanceBeforeFinalized: fixture.advanceBeforeFinalized,
        semifinalAdvanceBeforeFinalized: fixture.semifinalAdvanceBeforeFinalized,
      },
      notes,
      failures,
    }
    await writeFile(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`)
    await writeFile(path.join(artifactDir, 'summary.json'), `${JSON.stringify(report, null, 2)}\n`)
    if (failures.length > 0) throw new Error(`Browser playoff champion scenario failed: ${failures.join('; ')}`)
    return report
  } catch (error) {
    await browser(session, ['screenshot', path.join(artifactDir, 'failure.png')], { timeout: 60_000 }).catch(() => {})
    const consoleOutput = await browser(session, ['console']).catch((consoleError) => `console unavailable: ${consoleError.message}`)
    const errorOutput = await browser(session, ['errors']).catch((errorError) => `errors unavailable: ${errorError.message}`)
    const networkOutput = await browser(session, ['network', 'requests']).catch((networkError) => `network unavailable: ${networkError.message}`)
    await writeFile(path.join(artifactDir, 'console.txt'), `${consoleOutput}\n`).catch(() => {})
    await writeFile(path.join(artifactDir, 'errors.txt'), `${errorOutput}\n`).catch(() => {})
    await writeFile(path.join(artifactDir, 'network.txt'), `${networkOutput}\n`).catch(() => {})
    debug = { ...debug, consoleOutput, errorOutput, networkOutput }
    const report = {
      status: 'FAIL',
      season,
      artifactDir,
      fixture: {
        runId: fixture.runId,
        leagueId: fixture.league.id,
        leagueSeasonId: fixture.currentSeason.id,
        championMemberId: fixture.championMember.id,
        championTeamName: fixture.championMember.team_name,
        finalMatchupId: fixture.final.id,
      },
      error: error instanceof Error ? error.message : String(error),
      debug,
      notes,
    }
    await writeFile(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`).catch(() => {})
    throw error
  }
}

if (isMainModule(import.meta.url)) {
  const seasonArg = process.argv.find((arg) => arg.startsWith('--season='))
  const season = seasonArg ? Number(seasonArg.split('=')[1]) : 0
  import('./browser-scenario-registry.mjs').then(({ browserScenarioById }) => (
    browserScenarioById('playoffs').run({ args: { browserFullSweep: false }, season })
  )).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
