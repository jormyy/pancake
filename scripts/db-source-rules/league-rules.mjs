export const normalizeSql = (sql) => sql
  .replace(/--[^\n]*/g, ' ')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/\s+/g, ' ')
  .replace(/\s*(::|[=<>+\-*/(),;])\s*/g, '$1')
  .trim()
  .toLowerCase()

const failuresFor = (definitions, name, requirements) => {
  const entries = [...definitions].filter(([key]) => key.replace(/\(.*$/, '') === name)
  if (entries.length === 0) return [`${name}: missing function`]
  return entries.flatMap(([key, sql]) => {
    const normalized = normalizeSql(sql)
    return requirements.filter(([, pattern]) => !pattern.test(normalized)).map(([message]) => `${key}: ${message}`)
  })
}

const forbiddenFor = (definitions, name, pattern, message) =>
  [...definitions]
    .filter(([key]) => key.replace(/\(.*$/, '') === name)
    .flatMap(([key, sql]) => pattern.test(normalizeSql(sql)) ? [`${key}: ${message}`] : [])

export const weeklyAddFailures = ({ definitions }) => [
  ...failuresFor(definitions, 'private.weekly_add_limit_reached', [
    ['a null limit stays unlimited and the limit is reached at the boundary', /p_limit\s+IS\s+NOT\s+NULL[\s\S]*COALESCE\s*\(\s*p_used\s*,\s*0\s*\)\s*>=\s*p_limit/i],
  ]),
  ...failuresFor(definitions, 'private.assert_weekly_add_available', [
    ['the add gate must use the shared limit message and PA001', /private\.weekly_add_limit_message\s*\(\s*v_used\s*,\s*v_limit\s*,\s*v_resets_at\s*\)[\s\S]*ERRCODE\s*=\s*'PA001'/i],
  ]),
  ...failuresFor(definitions, 'private.consume_weekly_add', [
    ['an accepted add must increment the week counter once', /SET\s+add_count\s*=\s*count_row\.add_count\s*\+\s*1/i],
  ]),
  ...failuresFor(definitions, 'private.weekly_add_limit_reset_label', [
    ['the reset label must use the league add-week timezone', /AT\s+TIME\s+ZONE\s+private\.add_week_timezone\s*\(\s*\)/i],
  ]),
  ...failuresFor(definitions, 'private.weekly_add_limit_message', [
    ['the rejection message must use the shared reset label', /private\.weekly_add_limit_reset_label\s*\(\s*p_resets_at\s*\)/i],
  ]),
  ...failuresFor(definitions, 'public.commissioner_override_weekly_add_count_atomic', [
    ['the override must require the commissioner', /private\.is_commissioner\s*\(\s*p_league_id\s*\)/i],
    ['the override must count only the current add week', /v_week\s*:=\s*private\.current_add_week_number\s*\([^)]*\)[\s\S]*INSERT\s+INTO\s+weekly_add_counts[\s\S]*\bv_week\b/i],
    ['the override must log commissioner_add_count_override', /private\.log_league_activity\s*\([\s\S]*'commissioner_add_count_override'/i],
  ]),
  ...forbiddenFor(definitions, 'public.commissioner_override_weekly_add_count_atomic', /\bUPDATE\s+leagues\b/i, 'the override must not update the league weekly limit'),
]

export const taxiTenureFailures = ({ definitions }) => [
  ...failuresFor(definitions, 'private.taxi_start_year', [
    ['tenure must follow the player in the league across owners and seasons', /WHERE\s+roster\.league_id=p_league_id\s+AND\s+roster\.player_id=p_player_id/i],
    ['tenure history must follow the player in the league', /WHERE\s+history\.league_id=p_league_id\s+AND\s+history\.player_id=p_player_id/i],
  ]),
  ...failuresFor(definitions, 'private.assert_taxi_acquisition_allowed', [
    ['taxi tenure must compare the season against taxi_start_year and taxi_max_seasons', /season\.season_year\s*-\s*private\.taxi_start_year\s*\([^)]*\)\s*>=\s*league\.taxi_max_seasons/i],
    ['a taxi exit must remain permanent', /league_member_taxi_exits[\s\S]*cannot return/i],
  ]),
  ...failuresFor(definitions, 'private.enforce_taxi_lifecycle', [
    ['carry-over must enforce the tenure cap and record the exit', /v_year\s*-\s*v_prior_year\s*>=\s*v_cap[\s\S]*league_member_taxi_exits/i],
  ]),
  ...failuresFor(definitions, 'private.check_trade_legality', [
    ['trade destinations must enforce the same tenure cap', /v_league\.taxi_max_seasons\s+IS\s+NOT\s+NULL\s+AND\s+v_year\s*-\s*private\.taxi_start_year\s*\([^)]*\)\s*>=\s*v_league\.taxi_max_seasons/i],
  ]),
]

export const playoffFailures = ({ definitions }) => [
  ...failuresFor(definitions, 'public.generate_playoff_bracket_atomic', [
    ['unfinished regular-season matchups must block generation', /Regular season matchups must be finalized before generating playoffs/i],
    ['an existing bracket must not be regenerated', /matchup_type\s*<>\s*'regular_season'[\s\S]*RETURN[\s\S]*skipped[\s\S]*true/i],
    ['the default entrant count must be six for ten or more teams and four otherwise', /COALESCE\s*\(\s*v_league\.playoff_entrants\s*,\s*CASE\s+WHEN\s+v_member_count\s*>=\s*10\s+THEN\s+6\s+ELSE\s+4\s+END\s*\)/i],
  ]),
]

export const rookieDraftOrderFailures = ({ definitions }) => [
  ...failuresFor(definitions, 'public.generate_linear_draft_order', [
    ['only the commissioner may generate the draft order', /Only the commissioner can generate draft order/i],
    ['the order must use previous-season standings from worst to best', /ORDER BY\s+has_standings\s+DESC\s*,\s*win_rate\s+ASC\s*,\s*points_per_game\s+DESC/i],
  ]),
  ...failuresFor(definitions, 'public.start_rookie_draft_atomic', [
    ['a snake order must reverse in even rounds', /rookie_draft_order\s*=\s*'snake'\s+AND\s+rounds\.round\s*%\s*2\s*=\s*0\s+THEN\s+v_order_count\s*-\s*ordered\.position\s*\+\s*1/i],
  ]),
  ...failuresFor(definitions, 'public.update_league_settings_atomic', [
    ['only linear or snake rookie orders are accepted', /rookie_draft_order[\s\S]*NOT\s+IN\s*\(\s*'linear'\s*,\s*'snake'\s*\)/i],
  ]),
]

export const draftPickYearFailures = ({ definitions }) => [
  ...failuresFor(definitions, 'private.draft_year_for_season', [
    ['a rookie draft must use the prior calendar year', /SELECT\s+p_season_year\s*-\s*1/i],
  ]),
  ...failuresFor(definitions, 'public.update_league_settings_atomic', [
    ['the future pick window must not shrink below a traded pick year', /v_future_pick_years\s*<\s*v_league\.future_pick_years[\s\S]*v_future_pick_years\s*<\s*v_required_pick_years[\s\S]*traded or included in a trade/i],
  ]),
]

export const timelinePrivacyFailures = ({ definitions }) => [
  ...failuresFor(definitions, 'public.view_team_timeline', [
    ['outsiders must be rejected', /viewer IS NULL OR NOT EXISTS[\s\S]*This team timeline is not available/i],
    ['member events must stay with their member', /visibility\s*<>\s*'member'\s+OR\s+member_id\s*=\s*viewer/i],
    ['participant events must stay with participants', /visibility\s*<>\s*'participants'\s+OR\s+viewer::text\s*=\s*ANY\s*\(\s*members\s*\)/i],
    ['other member details must be redacted', /page\.member_id\s*=\s*viewer\s+THEN\s+page\.detail\s+ELSE/i],
  ]),
  ...[...definitions]
    .filter(([key]) => key.replace(/\(.*$/, '') === 'public.view_team_timeline')
    .flatMap(([key, sql]) => {
      const whitelist = /field\.key\s+IN\s*\(([^)]*)\)/i.exec(normalizeSql(sql))?.[1]
      if (!whitelist) return [`${key}: other members' detail must use an explicit field allowlist`]
      return /'notes'/.test(whitelist) ? [`${key}: trade notes must not be visible to other members`] : []
    }),
]

export const legalRosterGateFailures = ({ definitions }) => [
  ...failuresFor(definitions, 'private.assert_legal_roster', [
    ['legal roster kinds must map to PA005, PA009 and PA003', /ERRCODE\s*=\s*CASE\s+v_kind\s+WHEN\s+'ir'\s+THEN\s+'PA005'\s+WHEN\s+'taxi'\s+THEN\s+'PA009'\s+ELSE\s+'PA003'\s+END/i],
  ]),
  ...failuresFor(definitions, 'public.add_free_agent_atomic', [
    ['free-agent adds must call private.assert_legal_roster', /PERFORM\s+private\.assert_legal_roster\s*\(/i],
  ]),
  ...failuresFor(definitions, 'public.create_waiver_claim_atomic', [
    ['waiver claim creation must raise PA005, PA009 and PA003', /ERRCODE\s*=\s*CASE\s+v_problem_kind\s+WHEN\s+'ir'\s+THEN\s+'PA005'\s+WHEN\s+'taxi'\s+THEN\s+'PA009'\s+ELSE\s+'PA003'\s+END/i],
  ]),
  ...failuresFor(definitions, 'public.edit_waiver_claim_atomic', [
    ['waiver claim edits must raise PA005, PA009 and PA003', /ERRCODE\s*=\s*CASE\s+v_problem_kind\s+WHEN\s+'ir'\s+THEN\s+'PA005'\s+WHEN\s+'taxi'\s+THEN\s+'PA009'\s+ELSE\s+'PA003'\s+END/i],
  ]),
  ...failuresFor(definitions, 'private.prevent_pending_waiver_claim_with_ineligible_ir', [
    ['pending claims must raise PA005, PA009 and PA003', /ERRCODE\s*=\s*CASE\s+v_problem_kind\s+WHEN\s+'ir'\s+THEN\s+'PA005'\s+WHEN\s+'taxi'\s+THEN\s+'PA009'\s+ELSE\s+'PA003'\s+END/i],
  ]),
  ...failuresFor(definitions, 'public.submit_trade_offer_atomic', [
    ['trade offers must check legality and raise PT409 for proposer reasons', /private\.check_trade_legality\s*\([\s\S]*WHERE\s+team->>'memberId'\s*=\s*p_member_id::text[\s\S]*ERRCODE\s*=\s*'PT409'/i],
  ]),
  ...failuresFor(definitions, 'public.complete_accepted_trade_atomic', [
    ['accepted trades must hold on PA010 or PT409', /EXCEPTION\s+WHEN\s+SQLSTATE\s+'PA010'\s+OR\s+SQLSTATE\s+'PT409'\s+THEN[\s\S]*public\.hold_trade_for_legality_atomic\s*\(/i],
  ]),
]

export default function leagueRules({ definitions }) {
  return [
    ...weeklyAddFailures({ definitions }),
    ...taxiTenureFailures({ definitions }),
    ...playoffFailures({ definitions }),
    ...rookieDraftOrderFailures({ definitions }),
    ...draftPickYearFailures({ definitions }),
    ...timelinePrivacyFailures({ definitions }),
    ...legalRosterGateFailures({ definitions }),
  ]
}
