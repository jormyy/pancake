import { describe, expect, it } from 'vitest'

// The drop check parses the whole migration history and competes with other workers in the full suite.
const MIGRATION_SCAN_TIMEOUT_MS = 30_000

describe('canonical database function sources', () => {
    // check:db-function-sources already verifies parity across the checkout. Exercise the regressions that
    // a matching source and regenerated catalog could both carry after a function is recreated.
    it('requires a pinned lookup path on replacement definers and refuses inherited anonymous RPC grants', async () => {
        const { default: checkAccess } = await import('../scripts/db-source-rules/function-access.mjs')
        const key = 'public.get_member_transaction_state(uuid,uuid)'
        const declaration = `CREATE OR REPLACE FUNCTION ${key} RETURNS integer LANGUAGE sql SECURITY DEFINER`
        const definition = `${declaration} /* SET search_path = public */ AS $$ SELECT 0 $$;`
        const definitions = new Map([[key, definition]])
        const owner = { owner: 'postgres', acl: ['postgres|EXECUTE|false|postgres'] }
        const members = { ...owner, acl: [...owner.acl, 'authenticated|EXECUTE|false|postgres'] }
        expect(checkAccess({ definitions, functions: { [key]: members } })).toEqual([
            `${key}: SECURITY DEFINER must pin search_path`,
        ])
        definitions.set(key, `${declaration} SET search_path = '' AS $$ SELECT 0 $$;`)
        expect(checkAccess({ definitions, functions: { [key]: members } })).toEqual([])
        for (const role of ['PUBLIC', 'anon']) {
            const functions = { [key]: { ...owner, acl: [...members.acl, `${role}|EXECUTE|false|postgres`] } }
            expect(checkAccess({ definitions, functions })).toEqual([`${key}: anonymous execution of a public RPC`])
        }
    })

    it('excludes functions whose latest migration event is a drop', async () => {
        const { latestFunctionDefinitions, latestFunctionDefinition } = await import('../scripts/check-db-function-sources.mjs')

        expect((await latestFunctionDefinitions()).has('public.is_username_available')).toBe(false)
        await expect(latestFunctionDefinition('public', 'is_username_available')).rejects.toThrow(/dropped after its latest definition/)
    }, MIGRATION_SCAN_TIMEOUT_MS)

    it('parses lifecycle DDL without treating comments, strings, or bodies as declarations', async () => {
        const { functionLifecycleEventsInSource } = await import('../scripts/check-db-function-sources.mjs')
        const events = functionLifecycleEventsInSource(`
            /* CREATE FUNCTION public.block_comment() RETURNS void AS $$ BEGIN END $$ LANGUAGE plpgsql; */
            CREATE FUNCTION "Custom"."QuotedName"(value text) RETURNS void AS $body$
            BEGIN
              PERFORM 'CREATE FUNCTION public.body_text()';
              -- DROP FUNCTION public.body_comment();
            END
            $body$ LANGUAGE plpgsql;
            CREATE OR REPLACE FUNCTION public.repeated(value int) RETURNS int AS $$ SELECT value $$ LANGUAGE sql;
            CREATE OR REPLACE FUNCTION public.repeated(value text) RETURNS text AS $$ SELECT value $$ LANGUAGE sql;
            DROP FUNCTION IF EXISTS "Custom"."QuotedName"(text);
        `)

        expect(events.map(({ type, key, identityKey }) => ({ type, key, identityKey }))).toEqual([
            { type: 'create', key: 'Custom.QuotedName', identityKey: 'Custom.QuotedName(text)' },
            { type: 'create', key: 'public.repeated', identityKey: 'public.repeated(integer)' },
            { type: 'create', key: 'public.repeated', identityKey: 'public.repeated(text)' },
            { type: 'drop', key: 'Custom.QuotedName', identityKey: 'Custom.QuotedName(text)' },
        ])
    })

    it('keeps overload identities distinct through canonical paths and parity checks', async () => {
        const {
            checkFunctionSourceText,
            latestFunctionDefinitionsInSource,
            sourcePathForFunctionKey,
        } = await import('../scripts/check-db-function-sources.mjs')
        const integerDefinition = 'CREATE FUNCTION public.repeated(value int) RETURNS int AS $$ SELECT value $$ LANGUAGE sql;'
        const textDefinition = 'CREATE FUNCTION public.repeated(value text) RETURNS text AS $$ SELECT value $$ LANGUAGE sql;'
        const definitions = latestFunctionDefinitionsInSource(`${integerDefinition}\n${textDefinition}`)

        expect([...definitions.keys()]).toEqual(['public.repeated(integer)', 'public.repeated(text)'])
        expect(sourcePathForFunctionKey('public.repeated(integer)')).toMatch(/public\/repeated__integer\.sql$/)
        expect(sourcePathForFunctionKey('public.repeated(text)')).toMatch(/public\/repeated__text\.sql$/)
        expect(checkFunctionSourceText('public.repeated(integer)', definitions.get('public.repeated(integer)')!, integerDefinition)).toEqual([])
        expect(checkFunctionSourceText('public.repeated(text)', definitions.get('public.repeated(text)')!, textDefinition)).toEqual([])
    })

    it('keeps declaration offsets after non-BMP text in SQL bodies and comments', async () => {
        const { functionLifecycleEventsInSource } = await import('../scripts/check-db-function-sources.mjs')
        const first = "CREATE FUNCTION public.alert_body() RETURNS text AS $$ SELECT '🏆' $$ LANGUAGE sql;"
        const second = 'CREATE FUNCTION public.next_worker(p_limit int DEFAULT 100,p_seconds int DEFAULT 60) RETURNS int AS $$ SELECT p_limit $$ LANGUAGE sql;'
        const source = `${first}\n-- 🥞 CREATE FUNCTION public.ignored()\n${second}`
        const events = functionLifecycleEventsInSource(source)
        expect(events.map(event => event.identityKey)).toEqual(['public.alert_body()', 'public.next_worker(integer,integer)'])
        expect(events.map(event => source.slice(event.start, event.end))).toEqual([first, second])
        expect(events.map(event => event.type === 'create' ? event.definition : '')).toEqual([first, second])
    })

    it('moves canonical ownership through ALTER FUNCTION rename chains', async () => {
        const { latestFunctionDefinitionsInSource } = await import('../scripts/check-db-function-sources.mjs')
        const definitions = latestFunctionDefinitionsInSource(`
            CREATE FUNCTION public.original(value uuid) RETURNS uuid AS $$ SELECT value $$ LANGUAGE sql;
            ALTER FUNCTION public.original(uuid) RENAME TO intermediate;
            ALTER FUNCTION public.intermediate(uuid) SET search_path = public;
            DO $$ BEGIN
              ALTER FUNCTION public.intermediate(uuid) RENAME TO final_name;
            END $$;
            CREATE FUNCTION public.original(value uuid) RETURNS uuid AS $$ SELECT NULL::uuid $$ LANGUAGE sql;
        `)

        expect([...definitions.keys()]).toEqual(['public.final_name', 'public.original'])
        expect(definitions.get('public.final_name')).toContain('FUNCTION public.final_name(')
        expect(definitions.get('public.final_name')).toContain('SELECT value')
        expect(definitions.get('public.final_name')).toContain('SET search_path = public')
        expect(definitions.get('public.original')).toContain('SELECT NULL::uuid')
    })

    it('detects owner and ACL mutations independently of function source', async () => {
        const { catalogMetadataFailures } = await import('../scripts/check-db-function-sources.mjs')
        const expected = {
            owner: 'postgres',
            acl: ['service_role|EXECUTE|false|postgres'],
        }

        expect(catalogMetadataFailures('public.example()', expected, expected)).toEqual([])
        expect(catalogMetadataFailures('public.example()', expected, {
            ...expected,
            owner: 'authenticated',
        })).toEqual([
            'public.example(): owner differs: expected postgres, found authenticated',
        ])
        expect(catalogMetadataFailures('public.example()', expected, {
            ...expected,
            acl: ['authenticated|EXECUTE|false|postgres'],
        })).toEqual(['public.example(): ACL differs'])
    })
})
