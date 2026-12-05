import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { dbSourceRuleFailures } from '../scripts/check-db-function-sources.mjs'

const directories: string[] = []
afterEach(async () => Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))))

const rules = async (files: Record<string, string>) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'db-source-rules-'))
    directories.push(directory)
    await Promise.all(Object.entries(files).map(([name, source]) => writeFile(path.join(directory, name), source)))
    return directory
}

describe('database source rules', () => {
    it('reports every failure each rule module returns, prefixed by its file', async () => {
        const directory = await rules({
            'definer-search-path.mjs': `export default ({ definitions }) => [...definitions].filter(([, sql]) => /SECURITY DEFINER/.test(sql) && !/SET search_path/.test(sql)).map(([key]) => key + ' must set search_path')`,
            'notes.md': 'not a rule',
        })
        const definitions = new Map([
            ['public.unsafe', 'CREATE FUNCTION public.unsafe() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ select $$'],
            ['public.safe', "CREATE FUNCTION public.safe() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$ select $$"],
        ])

        expect(await dbSourceRuleFailures(definitions, directory)).toEqual(['definer-search-path.mjs: public.unsafe must set search_path'])
    })

    it('passes when the rule directory does not exist', async () => {
        expect(await dbSourceRuleFailures(new Map(), path.join(tmpdir(), 'pancake-no-db-source-rules'))).toEqual([])
    })
})

const definition = (body: string) => `CREATE OR REPLACE FUNCTION private.job(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_now timestamp := timezone('America/New_York', p_now); v_min integer:=extract(minute FROM p_now)::int;
BEGIN
${body}
END;
$$;`

describe('exact-time cron gate rule', () => {
    it.each([
        ['an hour inequality', 'IF EXTRACT(HOUR FROM v_now)::int <> 9 THEN RETURN; END IF;'],
        ['an hour and minute equality', 'IF EXTRACT(HOUR FROM v_now)::int = p_hour\n AND EXTRACT(MINUTE FROM v_now)::int = p_minute THEN RETURN; END IF;'],
        ['a minute modulo through a variable', 'IF v_min%15=0 THEN RETURN; END IF;'],
        ['a minute equality through a variable', 'IF v_min=17 THEN RETURN; END IF;'],
        ['a nested minute modulo', "IF (extract(minute FROM (p_now AT TIME ZONE 'UTC'))::int)%5=0 THEN RETURN; END IF;"],
        ['a weekday comparison', 'IF 1 = extract(isodow FROM v_now) THEN RETURN; END IF;'],
        ['a date_part equality', "IF date_part('hour', v_now) = 8 THEN RETURN; END IF;"],
        ['a weekday set', 'IF EXTRACT(ISODOW FROM v_now)::int IN (6, 7) THEN RETURN; END IF;'],
        ['a day set', 'IF EXTRACT(DAY FROM v_now)::int IN (1, 15) THEN RETURN; END IF;'],
    ])('rejects %s and names the fix', async (_label, body) => {
        const { default: noExactTimeGates } = await import('../scripts/db-source-rules/no-exact-time-gates.mjs')

        const failures = noExactTimeGates({ definitions: new Map([['private.job', definition(body)]]) })

        expect(failures.length).toBeGreaterThan(0)
        expect(failures[0]).toMatch(/^private\.job line \d+ .*exact-time cron gate; add a private\.work_kinds row with a cadence$/)
    })

    it.each([
        ['a due-since time check', 'IF v_now::time < make_time(9,0,0) THEN RETURN; END IF;'],
        ['a minute threshold', 'IF v_min>=17 THEN RETURN; END IF;'],
        ['weekday arithmetic', "PERFORM substring('SMTWTFS', extract(dow FROM v_now)::integer + 1, 1);"],
        ['a bucket key', "PERFORM (extract(minute FROM p_now)::int/15)::text;"],
        ['a month set', 'IF EXTRACT(MONTH FROM v_now)::int IN (1, 7) THEN RETURN; END IF;'],
        ['a gate inside a comment or string', "-- IF v_min%15=0\nPERFORM 'extract(minute FROM now())=0';"],
    ])('accepts %s', async (_label, body) => {
        const { default: noExactTimeGates } = await import('../scripts/db-source-rules/no-exact-time-gates.mjs')

        expect(noExactTimeGates({ definitions: new Map([['private.job', definition(body)]]) })).toEqual([])
    })
})

const fn = (key: string, attributes: string, body: string) => [key, `CREATE OR REPLACE FUNCTION ${key}(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql ${attributes} SET search_path = '' AS $$
BEGIN
${body}
END;
$$;`] as const

const boundedWorkers = async (...definitions: (readonly [string, string])[]) => {
    const { default: rule } = await import('../scripts/db-source-rules/bounded-workers.mjs')
    return rule({ definitions: new Map(definitions) })
}

describe('bounded worker rule', () => {
    it.each([
        ['a direct row lock', 'PERFORM 1 FROM public.faab_balances WHERE id=p_id FOR UPDATE;'],
        ['a share lock', 'PERFORM 1 FROM public.players WHERE id=p_id FOR SHARE;'],
        ['a lock in a callee', 'RETURN private.ensure_balance(p_id);'],
        ['a lock two calls away', 'RETURN public.preview(p_id);'],
    ])('rejects a read RPC that reaches %s', async (_label, body) => {
        const failures = await boundedWorkers(
            fn('public.view_trade', 'STABLE', body),
            fn('public.preview', '', 'RETURN private.ensure_balance(p_id);'),
            fn('private.ensure_balance', '', 'PERFORM 1 FROM public.faab_balances WHERE id=p_id FOR NO KEY UPDATE;'),
        )

        expect(failures[0]).toMatch(/^public\.view_trade( -> \S+)* line \d+ .*: read RPCs must not lock; move the lock to the writer RPC$/)
    })

    it('accepts a read RPC whose callees only read, and a writer that locks', async () => {
        expect(await boundedWorkers(
            fn('public.view_trade', 'STABLE', 'RETURN private.read_balance(p_id);'),
            fn('private.read_balance', 'STABLE', "PERFORM 'FOR UPDATE'; -- FOR UPDATE\nRETURN NULL;"),
            fn('public.accept_trade', '', 'PERFORM 1 FROM public.faab_balances WHERE id=p_id FOR UPDATE;'),
        )).toEqual([])
    })

    it.each([
        ['an unbounded delete', "DELETE FROM public.perf_beacons WHERE received_at < now() - interval '30 days';", /'DELETE FROM .*': unbounded worker statement/],
        ['an unbounded update', "UPDATE public.sync_runs r SET status='failed' WHERE r.finished_at IS NULL;", /'UPDATE .*': unbounded worker statement/],
        ['an oversized batch', 'WITH victims AS (SELECT r.id FROM public.work_items r ORDER BY r.id LIMIT 20000 FOR UPDATE SKIP LOCKED)\n  DELETE FROM public.work_items r USING victims v WHERE r.id=v.id;', /LIMIT 20000 is above 5000 rows: unbounded worker statement/],
        ['a scalar subquery limit', 'DELETE FROM public.work_items WHERE id IN (SELECT r.id FROM public.work_items r LIMIT 10);', /'DELETE FROM .*': unbounded worker statement/],
        ['a LIMIT ALL batch', 'WITH victims AS (SELECT r.id FROM public.work_items r LIMIT ALL)\n  DELETE FROM public.work_items r USING victims v WHERE r.id=v.id;', /'DELETE FROM .*': unbounded worker statement/],
        ['an unbounded truncate', 'TRUNCATE TABLE public.work_items;', /'TRUNCATE TABLE .*': unbounded worker statement/],
    ])('rejects %s in a retention worker', async (_label, body, message) => {
        const failures = await boundedWorkers(fn('private.retain_rows', '', body))

        expect(failures).toHaveLength(1)
        expect(failures[0]).toMatch(message)
        expect(failures[0]).toMatch(/batch with LIMIT and return remaining$/)
    })

    it('accepts a retention worker that deletes in bounded batches', async () => {
        expect(await boundedWorkers(fn('private.retain_rows', '',
            'WITH victims AS (SELECT r.id FROM public.work_items r ORDER BY r.id LIMIT 512 FOR UPDATE SKIP LOCKED)\n  DELETE FROM public.work_items r USING victims v WHERE r.id=v.id;\nRETURN NULL;'))).toEqual([])
    })

    it('resolves a double-quoted callee name like an unquoted one', async () => {
        const failures = await boundedWorkers(
            fn('public.view_trade', 'STABLE', 'RETURN "private"."ensure_balance"(p_id);'),
            fn('private.ensure_balance', '', 'PERFORM 1 FROM public.faab_balances WHERE id=p_id FOR NO KEY UPDATE;'),
        )

        expect(failures[0]).toMatch(/^public\.view_trade -> private\.ensure_balance line \d+ .*: read RPCs must not lock/)
    })
})

describe('protected history rule', () => {
    it.each([
        ['a retention worker deleting trade receipts', fn('private.retain_trade_receipts', '', 'DELETE FROM private.trade_offer_requests WHERE created_at < p_id;'), /^private\.retain_trade_receipts line \d+ 'DELETE FROM private\.trade_offer_requests.*: retention never deletes/],
        ['a retention worker deleting official statistics', fn('private.retain_stats', '', 'DELETE FROM public.player_game_stats WHERE game_id = p_id;'), /^private\.retain_stats line \d+ 'DELETE FROM public\.player_game_stats.*: retention never deletes/],
        ['any function deleting trade receipts', fn('public.cleanup_receipts', '', 'DELETE FROM private.trade_offer_requests WHERE user_id = p_id;'), /^public\.cleanup_receipts line \d+ 'DELETE FROM private\.trade_offer_requests.*: retention never deletes/],
    ])('rejects %s', async (_label, [key, body], message) => {
        const { protectedHistoryFailures } = await import('../scripts/db-source-rules/protected-history.mjs')

        expect(protectedHistoryFailures({ definitions: new Map([[key, body]]) })[0]).toMatch(message)
    })

    it('rejects a migration that deletes trade receipts', async () => {
        const { protectedHistoryFailures } = await import('../scripts/db-source-rules/protected-history.mjs')

        expect(protectedHistoryFailures({
            definitions: new Map(),
            migrations: [['20270101000000_bad.sql', 'DELETE FROM private.trade_offer_requests;']],
        })).toEqual(['20270101000000_bad.sql:1: retention never deletes private.trade_offer_requests or official statistics and history'])
    })

    it('accepts retention workers deleting bounded operational rows and a stats correction', async () => {
        const { protectedHistoryFailures } = await import('../scripts/db-source-rules/protected-history.mjs')

        expect(protectedHistoryFailures({ definitions: new Map([
            fn('private.retain_sync_runs', '', 'DELETE FROM public.sync_runs WHERE finished_at < p_id;'),
            fn('public.save_game_stats_atomic', '', 'DELETE FROM public.player_game_stats WHERE game_id = p_id;'),
        ]) })).toEqual([])
    })

    it('accepts a migration that mentions trade receipts only in a comment', async () => {
        const { protectedHistoryFailures } = await import('../scripts/db-source-rules/protected-history.mjs')

        expect(protectedHistoryFailures({
            definitions: new Map(),
            migrations: [['20270101000000_comment_only.sql', '-- private.trade_offer_requests is retained\nSELECT 1;']],
        })).toEqual([])
    })
})

describe('auto lineup rule', () => {
    it.each([
        ['plan_auto_ir deleting a roster row', fn('private.plan_auto_ir', '', 'DELETE FROM public.roster_players WHERE id = p_id;'), /deletes roster_players/],
        ['auto_manage_ir_service writing taxi', fn('public.auto_manage_ir_service', '', "UPDATE public.roster_players SET is_on_taxi = false WHERE id = p_id;"), /writes is_on_taxi/],
        ['auto_manage_ir_tipoff_service calling a drop routine', fn('public.auto_manage_ir_tipoff_service', '', 'PERFORM public.drop_player_atomic(p_id);'), /calls a drop routine/],
        ['apply_pre_tipoff_lineup calling waivers', fn('public.apply_pre_tipoff_lineup', '', 'PERFORM private.release_roster_player_to_waivers(p_id);'), /calls a drop routine/],
        ['auto_set_lineup_atomic toggling taxi', fn('public.auto_set_lineup_atomic', '', 'PERFORM public.toggle_taxi_atomic(p_id);'), /calls toggle_taxi_atomic/],
    ])('rejects %s', async (_label, [key, body], message) => {
        const { default: autoLineupNoDropFailures } = await import('../scripts/db-source-rules/auto-lineup-no-drop.mjs')

        const failures = autoLineupNoDropFailures({ definitions: new Map([[key, body]]) })

        expect(failures).toHaveLength(1)
        expect(failures[0]).toMatch(message)
        expect(failures[0]).toMatch(/Auto Lineup never changes taxi or drops a player; emit a taxi_ineligible notice instead$/)
    })

    it('accepts taxi reads, taxi_ineligible notices and unrelated drops', async () => {
        const { default: autoLineupNoDropFailures } = await import('../scripts/db-source-rules/auto-lineup-no-drop.mjs')

        expect(autoLineupNoDropFailures({ definitions: new Map([
            fn('private.plan_auto_ir', '', "PERFORM 1 FROM roster_players WHERE is_on_taxi AND NOT taxied;\nv_notices := v_notices || jsonb_build_object('reason', 'taxi_ineligible');"),
            fn('public.drop_player_atomic', '', 'DELETE FROM public.roster_players WHERE id = p_id;'),
        ]) })).toEqual([])
    })
})

describe('roster policy latch rule', () => {
    it('rejects another function assigning a latch', async () => {
        const { rosterPolicyLatchFailures } = await import('../scripts/db-source-rules/roster-policy-latch.mjs')

        expect(rosterPolicyLatchFailures({ definitions: new Map([
            fn('private.start_roster_policy', '', 'UPDATE private.league_roster_policies SET floor_activated_at = now() WHERE league_id = p_id;'),
        ]) })[0]).toMatch(/^private\.start_roster_policy line \d+ 'floor_activated_at = now\(\) WHERE league_id = p_id;': only private\.activate_league_roster_policy sets/)
    })

    it('rejects a migration assigning a latch outside a function', async () => {
        const { rosterPolicyLatchFailures } = await import('../scripts/db-source-rules/roster-policy-latch.mjs')

        expect(rosterPolicyLatchFailures({
            definitions: new Map(),
            migrations: [['20270101000000_bad.sql', 'UPDATE private.league_roster_policies SET ir_activated_at = now();']],
        })).toHaveLength(1)
    })

    it('accepts the activation function, its migration copy and latch reads', async () => {
        const { rosterPolicyLatchFailures } = await import('../scripts/db-source-rules/roster-policy-latch.mjs')
        const migration = `CREATE TABLE private.league_roster_policies (league_id uuid, floor_activated_at timestamptz, ir_activated_at timestamptz);
CREATE OR REPLACE FUNCTION private.activate_league_roster_policy(p_league_id uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE private.league_roster_policies
     SET floor_activated_at = COALESCE(floor_activated_at, now()),
         ir_activated_at = COALESCE(ir_activated_at, now())
   WHERE league_id = p_league_id;
  RETURN true;
END;
$$;`

        expect(rosterPolicyLatchFailures({
            definitions: new Map([
                fn('private.activate_league_roster_policy', '', 'UPDATE private.league_roster_policies SET floor_activated_at = COALESCE(floor_activated_at, now()), ir_activated_at = COALESCE(ir_activated_at, now()) WHERE league_id = p_id;'),
                fn('private.policy_ready', '', 'PERFORM 1 FROM private.league_roster_policies WHERE floor_activated_at IS NOT NULL AND ir_activated_at IS NOT NULL;'),
            ]),
            migrations: [['20261214011400_league_roster_policies.sql', migration]],
        })).toEqual([])
    })

    it('accepts a migration that mentions a latch only in a comment', async () => {
        const { rosterPolicyLatchFailures } = await import('../scripts/db-source-rules/roster-policy-latch.mjs')

        expect(rosterPolicyLatchFailures({
            definitions: new Map(),
            migrations: [['20270101000000_comment_only.sql', '-- floor_activated_at and ir_activated_at are set by activation\nSELECT 1;']],
        })).toEqual([])
    })
})

describe('trade publication ranking rule', () => {
    it.each([
        ['an insert from Hashtag', 'INSERT INTO public.dynasty_rankings(source, source_rank, player_id) SELECT \'hashtagbasketball.com\', rank, player_id FROM stage;', /trade publication writes only dynasty_rankings rows with source onenumberhoops\.com/],
        ['a delete without the source filter', 'DELETE FROM public.dynasty_rankings WHERE source_rank > 450;', /trade publication writes only dynasty_rankings rows with source onenumberhoops\.com/],
        ['an update without the source filter', 'UPDATE public.dynasty_rankings SET trade_value = 1;', /trade publication writes only dynasty_rankings rows with source onenumberhoops\.com/],
        ['a delete widened by OR', "DELETE FROM public.dynasty_rankings WHERE source = 'onenumberhoops.com' OR source_rank > 450;", /trade publication writes only dynasty_rankings rows with source onenumberhoops\.com/],
        ['an update widened by OR', "UPDATE public.dynasty_rankings SET trade_value = 1 WHERE source = 'onenumberhoops.com' OR player_id = p_id;", /trade publication writes only dynasty_rankings rows with source onenumberhoops\.com/],
        ['a write to players.dynasty_rank', 'UPDATE public.players SET dynasty_rank = 1 WHERE id = p_id;', /players\.dynasty_rank belongs to the Hashtag ranking sync/],
    ])('rejects %s', async (_label, body, message) => {
        const { default: tradePublishRankFailures } = await import('../scripts/db-source-rules/trade-publish-ranks.mjs')

        const failures = tradePublishRankFailures({ definitions: new Map([fn('public.publish_trade_values', '', body)]) })

        expect(failures).toHaveLength(1)
        expect(failures[0]).toMatch(message)
    })

    it('accepts trade publication restricted to onenumberhoops.com and Hashtag ranking ownership', async () => {
        const { default: tradePublishRankFailures } = await import('../scripts/db-source-rules/trade-publish-ranks.mjs')

        expect(tradePublishRankFailures({ definitions: new Map([
            fn('public.publish_trade_values', '', "INSERT INTO public.dynasty_rankings(source, source_rank, player_id) SELECT 'onenumberhoops.com', rank, player_id FROM stage;\nDELETE FROM public.dynasty_rankings WHERE source = 'onenumberhoops.com' AND source_rank > 450;"),
            fn('public.resolve_trade_value_review', '', "UPDATE public.dynasty_rankings SET player_id = p_id WHERE source = 'onenumberhoops.com';"),
            fn('public.replace_dynasty_rankings', '', "INSERT INTO public.dynasty_rankings(source, source_rank) SELECT 'hashtagbasketball.com', rank FROM stage;\nUPDATE public.players SET dynasty_rank = 1;"),
            fn('public.merge_players', '', 'UPDATE public.dynasty_rankings SET player_id = p_id;'),
        ]) })).toEqual([])
    })
})

describe('timeline trade block rule', () => {
    const catalog = (body: string) => `CREATE OR REPLACE FUNCTION private.timeline_event_catalog()
RETURNS TABLE(kind text, category text, visibility text)
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  VALUES
${body};
$$;`

    it.each([
        ['a trade-block event kind', "('trade.block', 'trades', 'public')", /^private\.timeline_event_catalog line \d+ '.*trade\.block.*: the team timeline never emits trade-block event kinds or reads trade_block_items$/],
        ['a trade-block table read', "('claim.awarded', 'claims', 'public') FROM public.trade_block_items", /^private\.timeline_event_catalog line \d+ '.*trade_block_items.*: the team timeline never emits trade-block event kinds or reads trade_block_items$/],
    ])('rejects %s', async (_label, body, message) => {
        const { timelineNoTradeBlockFailures } = await import('../scripts/db-source-rules/timeline-no-trade-block.mjs')

        const failures = timelineNoTradeBlockFailures(new Map([['private.timeline_event_catalog', catalog(body)]]))

        expect(failures).toHaveLength(1)
        expect(failures[0]).toMatch(message)
    })

    it('rejects the team timeline reading trade_block_items and names that function', async () => {
        const { timelineNoTradeBlockFailures } = await import('../scripts/db-source-rules/timeline-no-trade-block.mjs')
        const view = `CREATE OR REPLACE FUNCTION public.view_team_timeline()
RETURNS void LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT 1 FROM public.trade_block_items;
$$;`

        const failures = timelineNoTradeBlockFailures(new Map([['public.view_team_timeline', view]]))

        expect(failures).toHaveLength(1)
        expect(failures[0]).toMatch(/^public\.view_team_timeline line \d+ '.*trade_block_items.*: the team timeline never emits trade-block event kinds or reads trade_block_items$/)
    })

})

describe('year arithmetic rule', () => {
    const helper = (body: string) => `CREATE OR REPLACE FUNCTION public.pick_window_helper(p_date date)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v_next integer;
BEGIN
${body}
END;
$$;`
    const failuresFor = async (body: string) => {
        const { default: yearArithmetic } = await import('../scripts/db-source-rules/year-arithmetic.mjs')

        return yearArithmetic({ definitions: new Map([['public.pick_window_helper', helper(body)]]) })
    }

    it.each([
        ['extract year minus one', 'RETURN extract(year FROM p_date) - 1;'],
        ['a returned year literal minus one', 'RETURN 2025 - 1;'],
        ['an assigned year literal minus one', 'v_next := 2025 - 1;\nRETURN v_next;'],
    ])('rejects %s', async (_label, body) => {
        const failures = await failuresFor(body)

        expect(failures).toHaveLength(1)
        expect(failures[0]).toMatch(/^public\/pick_window_helper\.sql:\d+: .*: Convert between league season years and draft years only with private\.draft_year_for_season/)
    })

    it('accepts converters, extract year plus one and unrelated month arithmetic', async () => {
        expect(await failuresFor('RETURN private.draft_year_for_season(p_date);')).toEqual([])
        expect(await failuresFor('RETURN extract(year FROM p_date) + 1;')).toEqual([])
        expect(await failuresFor('RETURN extract(month FROM p_date) - 1;')).toEqual([])
    })
})

describe('league rule source checks', () => {
    const definitions = (entries: Record<string, string>) => new Map(Object.entries(entries))
    const formatSql = (sql: string) => sql
        .replace(/(::|[=<>+\-*/(),;])/g, ' $1 ')
        .replace(/\s+/g, '\n')
        .toUpperCase()
    const formatted = (entries: Record<string, string>) => definitions(Object.fromEntries(Object.entries(entries).map(([key, sql]) => [key, formatSql(sql)])))
    const planted = (good: Record<string, string>, name: string, search: string, replacement: string) =>
        formatted(Object.fromEntries(Object.entries(good).map(([key, sql]) => [key, key === name ? sql.replace(search, replacement) : sql])))

    const weekly = {
        'private.weekly_add_limit_reached': "SELECT p_limit IS NOT NULL AND COALESCE(p_used, 0) >= p_limit",
        'private.assert_weekly_add_available': "v_message := private.weekly_add_limit_message(v_used, v_limit, v_resets_at); RAISE EXCEPTION '%', v_message USING ERRCODE = 'PA001';",
        'private.consume_weekly_add': 'SET add_count = count_row.add_count + 1;',
        'private.weekly_add_limit_reset_label': "SELECT to_char(p_resets_at AT TIME ZONE private.add_week_timezone(), 'Dy')",
        'private.weekly_add_limit_message': "SELECT private.weekly_add_limit_reset_label(p_resets_at)",
        'public.commissioner_override_weekly_add_count_atomic': "IF NOT private.is_commissioner(p_league_id) THEN RAISE EXCEPTION 'only commissioner'; END IF; v_week := private.current_add_week_number(p_league_id,v_season_id); INSERT INTO weekly_add_counts (league_id,league_season_id,member_id,week_number,add_count) VALUES (p_league_id,v_season_id,p_member_id,v_week,p_add_count); PERFORM private.log_league_activity(p_league_id,v_season_id,'commissioner_add_count_override');",
    }
    const legal = {
        'private.assert_legal_roster': "RAISE EXCEPTION '%' ,v_message USING ERRCODE=CASE v_kind WHEN 'ir' THEN 'PA005' WHEN 'taxi' THEN 'PA009' ELSE 'PA003' END;",
        'public.add_free_agent_atomic': 'PERFORM private.assert_legal_roster(p_league_id,v_season_id,p_member_id);',
        'public.create_waiver_claim_atomic': "RAISE EXCEPTION '%',v_problem_message USING ERRCODE=CASE v_problem_kind WHEN 'ir' THEN 'PA005' WHEN 'taxi' THEN 'PA009' ELSE 'PA003' END;",
        'public.edit_waiver_claim_atomic': "RAISE EXCEPTION '%',v_problem_message USING ERRCODE=CASE v_problem_kind WHEN 'ir' THEN 'PA005' WHEN 'taxi' THEN 'PA009' ELSE 'PA003' END;",
        'private.prevent_pending_waiver_claim_with_ineligible_ir': "RAISE EXCEPTION '%',v_problem_message USING ERRCODE=CASE v_problem_kind WHEN 'ir' THEN 'PA005' WHEN 'taxi' THEN 'PA009' ELSE 'PA003' END;",
        'public.submit_trade_offer_atomic': "v_check_teams:=private.check_trade_legality(v_league,v_season,v_participants,v_check_items,v_plans,v_source); SELECT string_agg(reason->>'message',' ') INTO v_check_error FROM jsonb_array_elements(v_check_teams) team CROSS JOIN LATERAL jsonb_array_elements(team->'reasons') reason WHERE team->>'memberId'=p_member_id::text; IF v_check_error IS NOT NULL THEN RAISE EXCEPTION '%',v_check_error USING ERRCODE='PT409'; END IF;",
        'public.complete_accepted_trade_atomic': "EXCEPTION WHEN SQLSTATE 'PA010' OR SQLSTATE 'PT409' THEN PERFORM public.hold_trade_for_legality_atomic(p_trade_id,NULL); RETURN;",
    }
    const taxi = {
        'private.taxi_start_year': 'WHERE roster.league_id=p_league_id AND roster.player_id=p_player_id UNION ALL SELECT season.season_year FROM roster_transactions history JOIN league_seasons season ON season.id=history.league_season_id WHERE history.league_id=p_league_id AND history.player_id=p_player_id',
        'private.assert_taxi_acquisition_allowed': "IF EXISTS (SELECT 1 FROM league_member_taxi_exits) THEN RAISE EXCEPTION 'This player cannot return to taxi.'; END IF; IF season.season_year-private.taxi_start_year(p_league_id,p_player_id,season.season_year)>=league.taxi_max_seasons THEN RAISE EXCEPTION 'tenure'; END IF;",
        'private.enforce_taxi_lifecycle': 'IF v_cap IS NOT NULL AND v_year-v_prior_year >= v_cap THEN INSERT INTO league_member_taxi_exits VALUES (NEW.league_id,NEW.member_id,NEW.player_id,now()); END IF;',
        'private.check_trade_legality': 'WHEN v_league.taxi_max_seasons IS NOT NULL AND v_year-private.taxi_start_year(p_league_id,v_row.id,v_year)>=v_league.taxi_max_seasons THEN',
    }
    const playoffs = {
        'public.generate_playoff_bracket_atomic': "WHERE matchup_type <> 'regular_season' AND is_voided = false; IF FOUND THEN RETURN jsonb_build_object('inserted', 0, 'skipped', true); END IF; RAISE EXCEPTION 'Regular season matchups must be finalized before generating playoffs.'; v_playoff_size := COALESCE(v_league.playoff_entrants,CASE WHEN v_member_count >= 10 THEN 6 ELSE 4 END);",
    }
    const rookie = {
        'public.generate_linear_draft_order': "RAISE EXCEPTION 'Only the commissioner can generate draft order.'; ORDER BY has_standings DESC, win_rate ASC, points_per_game DESC",
        'public.start_rookie_draft_atomic': "WHEN v_draft.rookie_draft_order = 'snake' AND rounds.round % 2 = 0 THEN v_order_count - ordered.position + 1",
        'public.update_league_settings_atomic': "p_settings->>'rookie_draft_order' NOT IN ('linear','snake')",
    }
    const draftYears = {
        'private.draft_year_for_season': 'SELECT p_season_year - 1',
        'public.update_league_settings_atomic': "IF v_future_pick_years < v_league.future_pick_years THEN IF v_future_pick_years < v_required_pick_years THEN RAISE EXCEPTION 'Future draft years cannot be lower than % because a pick in that year has been traded or included in a trade.'; END IF; END IF;",
    }
    const timeline = {
        'public.view_team_timeline': "IF viewer IS NULL OR NOT EXISTS (SELECT 1 FROM league_members) THEN RAISE EXCEPTION 'This team timeline is not available.'; END IF; AND (visibility <> 'member' OR member_id = viewer) AND (visibility <> 'participants' OR viewer::text = ANY(members)); CASE WHEN page.member_id = viewer THEN page.detail ELSE (SELECT jsonb_object_agg(field.key, field.value) FROM jsonb_each(page.detail) field WHERE field.key IN ('id', 'trade_id')) END",
    }

    it('accepts the weekly add rules and rejects planted boundary and league-update violations', async () => {
        const { weeklyAddFailures } = await import('../scripts/db-source-rules/league-rules.mjs')
        const { latestFunctionDefinitions } = await import('../scripts/check-db-function-sources.mjs')

        expect(weeklyAddFailures({ definitions: await latestFunctionDefinitions() })).toEqual([])
        expect(weeklyAddFailures({ definitions: definitions(weekly) })).toEqual([])
        expect(weeklyAddFailures({ definitions: planted(weekly, 'private.weekly_add_limit_reached', '>= p_limit', '> p_limit') })).toHaveLength(1)
        expect(weeklyAddFailures({ definitions: planted(weekly, 'public.commissioner_override_weekly_add_count_atomic', 'v_week :=', 'UPDATE leagues SET weekly_add_limit = 1; v_week :=') }).join(' ')).toContain('public.commissioner_override_weekly_add_count_atomic')
    })

    it('accepts the taxi tenure rules and rejects a planted tenure violation', async () => {
        const { taxiTenureFailures } = await import('../scripts/db-source-rules/league-rules.mjs')

        expect(taxiTenureFailures({ definitions: definitions(taxi) })).toEqual([])
        expect(taxiTenureFailures({ definitions: planted(taxi, 'private.assert_taxi_acquisition_allowed', '>=league.taxi_max_seasons', '>league.taxi_max_seasons') })).toHaveLength(1)
        expect(taxiTenureFailures({ definitions: planted(taxi, 'private.assert_taxi_acquisition_allowed', 'league_member_taxi_exits', 'some_other_table') })).toHaveLength(1)
    })

    it('accepts the playoff rules and rejects a planted entrant default', async () => {
        const { playoffFailures } = await import('../scripts/db-source-rules/league-rules.mjs')

        expect(playoffFailures({ definitions: definitions(playoffs) })).toEqual([])
        expect(playoffFailures({ definitions: planted(playoffs, 'public.generate_playoff_bracket_atomic', 'THEN 6 ELSE 4', 'THEN 4 ELSE 4') })).toHaveLength(1)
    })

    it('accepts the rookie draft order rules and rejects a planted standings order', async () => {
        const { rookieDraftOrderFailures } = await import('../scripts/db-source-rules/league-rules.mjs')

        expect(rookieDraftOrderFailures({ definitions: definitions(rookie) })).toEqual([])
        expect(rookieDraftOrderFailures({ definitions: planted(rookie, 'public.generate_linear_draft_order', 'win_rate ASC', 'win_rate DESC') })).toHaveLength(1)
    })

    it('accepts the draft pick year rules and rejects a planted season-year window', async () => {
        const { draftPickYearFailures } = await import('../scripts/db-source-rules/league-rules.mjs')

        expect(draftPickYearFailures({ definitions: definitions(draftYears) })).toEqual([])
        expect(draftPickYearFailures({ definitions: planted(draftYears, 'public.update_league_settings_atomic', 'v_future_pick_years < v_required_pick_years', 'v_future_pick_years < 0') })).toHaveLength(1)
    })

    it('accepts the timeline privacy rules and rejects a planted member filter', async () => {
        const { timelinePrivacyFailures } = await import('../scripts/db-source-rules/league-rules.mjs')

        expect(timelinePrivacyFailures({ definitions: definitions(timeline) })).toEqual([])
        expect(timelinePrivacyFailures({ definitions: planted(timeline, 'public.view_team_timeline', "visibility <> 'member' OR member_id = viewer", 'TRUE') })).toHaveLength(1)
        expect(timelinePrivacyFailures({ definitions: planted(timeline, 'public.view_team_timeline', "'id', 'trade_id'", "'id', 'trade_id', 'notes'") })).toHaveLength(1)
    })

    it('accepts the legal roster gate rules and rejects a planted missing add guard', async () => {
        const { legalRosterGateFailures } = await import('../scripts/db-source-rules/league-rules.mjs')
        const { latestFunctionDefinitions } = await import('../scripts/check-db-function-sources.mjs')
        const missingAddGuard = { ...legal, 'public.add_free_agent_atomic': 'SELECT 1;' }

        expect(legalRosterGateFailures({ definitions: await latestFunctionDefinitions() })).toEqual([])
        expect(legalRosterGateFailures({ definitions: definitions(legal) })).toEqual([])
        expect(legalRosterGateFailures({ definitions: formatted(missingAddGuard) })[0]).toContain('public.add_free_agent_atomic')
    })

    it('keeps every league rule group passing on formatted real definitions', async () => {
        const { latestFunctionDefinitions } = await import('../scripts/check-db-function-sources.mjs')
        const rules = await import('../scripts/db-source-rules/league-rules.mjs')
        const real = formatted(Object.fromEntries(await latestFunctionDefinitions()))
        const taxiStart = [...real].find(([key]) => key.replace(/\(.*$/, '') === 'private.taxi_start_year')?.[1] ?? ''

        expect(taxiStart.toLowerCase().replace(/\s+/g, ' ')).toContain('roster.league_id = p_league_id')
        expect(rules.weeklyAddFailures({ definitions: real })).toEqual([])
        expect(rules.taxiTenureFailures({ definitions: real })).toEqual([])
        expect(rules.playoffFailures({ definitions: real })).toEqual([])
        expect(rules.rookieDraftOrderFailures({ definitions: real })).toEqual([])
        expect(rules.draftPickYearFailures({ definitions: real })).toEqual([])
        expect(rules.timelinePrivacyFailures({ definitions: real })).toEqual([])
        expect(rules.legalRosterGateFailures({ definitions: real })).toEqual([])
    })
})
