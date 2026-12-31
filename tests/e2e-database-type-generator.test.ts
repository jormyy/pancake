import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'vitest'
import ts from 'typescript'
import { runDatabaseTypeGenerator } from '../scripts/generate-database-types.mjs'

const generator = path.resolve('scripts/generate-database-types.mjs')

const enums = ['league_status', 'league_member_role', 'draft_type', 'draft_status', 'nomination_status', 'roster_slot_type', 'nba_position', 'waiver_claim_status', 'trade_status', 'trade_side', 'veto_type', 'matchup_type']

// As printed by Supabase CLI 2.122.1, 3.0.0 and 3.6.0, cut to the columns around the computed one.
const rosterPlayers = `{
                  Row: {
                    "player_id": string,"taxi_start_season_year": number | null,"locked_until_slate_end": boolean | null
                  }
                  ComputedFields: "locked_until_slate_end"
                }`

const baseTables: Record<string, string> = Object.fromEntries(['profiles', 'leagues', 'league_members', 'league_seasons', 'players', 'roster_players', 'weekly_lineups', 'player_game_stats', 'matchups', 'drafts', 'draft_picks'].map(name => [name, name === 'roster_players' ? rosterPlayers : '{ Row: unknown }']))

const partitionParents = ['edge_invocations', 'league_events', 'perf_beacons']

const rpcFunctions = `set_lineup_player_pin: { Args: { p_pin?: string } }; activate_roster_player_with_lineup_atomic: { Args: {
  p_free_action?: string; p_free_roster_player_id?: string; p_slot_type?: string
} }; get_live_checkpoint_work: { Returns: { checkpoint_at: string; checked_at: string; game_time: string }[] }`

const schema = (tables: Record<string, string>, graphqlTables = `{
      [_ in never]: never
    }`) => `export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  graphql_public: {
    Tables: ${graphqlTables}
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Enums: { ${enums.map(name => `${name}: string`).join('; ')} }
    Tables: { ${Object.entries(tables).map(([name, type]) => `${name}: ${type}`).join('; ')} }
    Functions: { ${rpcFunctions} }
  }
}`

const partitionedSchema = (months: string[], overrides: Record<string, string> = {}, graphqlTables?: string) => schema({
  ...baseTables,
  ...Object.fromEntries(partitionParents.map(parent => [parent, '{ Row: { id: number } }'])),
  ...Object.fromEntries(partitionParents.map(parent => [`${parent}_default`, '{ Row: { id: number } }'])),
  ...Object.fromEntries(partitionParents.flatMap(parent => months.map(month => [`${parent}_${month}`, '{ Row: { id: number } }']))),
  ...overrides,
}, graphqlTables)

const perFamilySchema = (months: Record<string, string[]>) => schema({
  ...baseTables,
  ...Object.fromEntries(partitionParents.map(parent => [parent, '{ Row: { id: number } }'])),
  ...Object.fromEntries(partitionParents.map(parent => [`${parent}_default`, '{ Row: { id: number } }'])),
  ...Object.fromEntries(partitionParents.flatMap(parent => months[parent].map(month => [`${parent}_${month}`, '{ Row: { id: number } }']))),
})

const generateCli = (directory: string, args: string[] = []) => execFileSync(process.execPath, [generator, ...args], {
  cwd: directory,
  env: { ...process.env, PATH: `${directory}${path.delimiter}${process.env.PATH}` },
})

const stateByDir = new Map<string, { generated: string; version: string }>()

const withGenerator = async (run: (directory: string) => Promise<void>) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'pancake-type-generator-'))
  try {
    await mkdir(path.join(directory, 'types'))
    await run(directory)
  } finally {
    stateByDir.delete(directory)
    await rm(directory, { recursive: true, force: true })
  }
}

const provide = async (directory: string, generated: string, version = '3.6.0') => {
  stateByDir.set(directory, { generated, version })
}

const provideCliStub = (directory: string, generated: string, version = '3.6.0') =>
  writeFile(path.join(directory, 'supabase'), `#!/usr/bin/env node
process.stdout.write(process.argv[2] === '--version' ? ${JSON.stringify(`${version}\n`)} : ${JSON.stringify(generated)})
`, { mode: 0o700 })

const generate = async (directory: string, args: string[] = []) => {
  const current = stateByDir.get(directory)
  if (!current) throw new Error(`Missing test schema fixture for ${directory}`)
  const result = await runDatabaseTypeGenerator({
    cwd: directory,
    check: args.includes('--check'),
    version: current.version,
    generated: current.generated,
  })
  if (result.status !== 0) {
    const error = new Error(result.error ?? 'generator failed') as Error & { status: number }
    error.status = result.status
    throw error
  }
}

const record = async (directory: string, generated: string) => {
  await provide(directory, generated)
  await generate(directory)
}

const assertCheckPasses = async (directory: string) => {
  await assert.doesNotReject(() => generate(directory, ['--check']))
}

const assertCheckFails = async (directory: string) => {
  let status: number | undefined
  try {
    await generate(directory, ['--check'])
  } catch (error) {
    status = (error as { status?: number }).status
  }
  assert.equal(status, 1, 'expected --check to fail')
}

test('CLI entrypoint generates types, checks parity, and rejects old Supabase CLI versions', async () => {
  await withGenerator(async directory => {
    await provideCliStub(directory, schema(baseTables))
    generateCli(directory)
    assert.match(await readFile(path.join(directory, 'types/database.ts'), 'utf8'), /profiles: /)
    assert.doesNotThrow(() => generateCli(directory, ['--check']))
    await provideCliStub(directory, schema({ ...baseTables, profiles: '{ Row: { id: string; renamed: string } }' }))
    assert.throws(() => generateCli(directory, ['--check']))
    await provideCliStub(directory, schema({ ...baseTables, roster_players: '{ Row: { player_id: string } }' }), '2.114.0')
    assert.throws(() => generateCli(directory), /Supabase CLI 2\.114\.0 is too old/)
  })
})

test('database type generation compiles after retired enums leave the schema', async () => {
  await withGenerator(async directory => {
    await record(directory, schema(baseTables))
    const output = await readFile(path.join(directory, 'types/database.ts'), 'utf8')
    assert.match(output, /p_pin\?: string \| null/)
    assert.match(output, /checkpoint_at: string \| null/)
    assert.match(output, /checked_at: string \| null/)
    assert.match(output, /game_time: string \| null/)
    const program = ts.createProgram([path.join(directory, 'types/database.ts')], { noEmit: true, noLib: true, strict: true, types: [] })
    assert.deepEqual(program.getSemanticDiagnostics().map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')), [])
  })
})

test('the roster lock column appears once, as the CLI generates it', async () => {
  await withGenerator(async directory => {
    await record(directory, schema(baseTables))
    const output = await readFile(path.join(directory, 'types/database.ts'), 'utf8')
    assert.deepEqual(output.match(/.*locked_until_slate_end.*/g)?.map(line => line.trim()), [
      'locked_until_slate_end: boolean | null',
      'ComputedFields: "locked_until_slate_end"',
    ])
    await assertCheckPasses(directory)
  })
})

test('a CLI that leaves computed columns out is refused and the recorded types stay', async () => {
  await withGenerator(async directory => {
    await record(directory, schema(baseTables))
    const recorded = await readFile(path.join(directory, 'types/database.ts'), 'utf8')
    await provide(directory, schema({ ...baseTables, roster_players: '{ Row: { player_id: string } }' }), '2.114.0')
    await assert.rejects(() => generate(directory), /Supabase CLI 2\.114\.0 is too old/)
    await assertCheckFails(directory)
    assert.equal(await readFile(path.join(directory, 'types/database.ts'), 'utf8'), recorded)
  })
})

test('check accepts unchanged schemas across month boundaries', async () => {
  await withGenerator(async directory => {
    await record(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01']))
    await provide(directory, partitionedSchema(['y2026m12', 'y2027m01', 'y2027m02']))
    await assertCheckPasses(directory)
    await provide(directory, partitionedSchema(['y2027m01', 'y2027m02', 'y2027m03']))
    await assertCheckPasses(directory)
  })
})

test('check fails when a distant month replaces the last expected month', async () => {
  await withGenerator(async directory => {
    await record(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01']))
    await provide(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m06']))
    await assertCheckFails(directory)
  })
})

test('check fails when only one partition family shifts by a month', async () => {
  await withGenerator(async directory => {
    const months = ['y2026m11', 'y2026m12', 'y2027m01']
    const families = Object.fromEntries(partitionParents.map(parent => [parent, months]))
    await record(directory, perFamilySchema(families))
    await provide(directory, perFamilySchema({ ...families, edge_invocations: ['y2026m12', 'y2027m01', 'y2027m02'] }))
    await assertCheckFails(directory)
  })
})

test('check fails when a dated ordinary table beside its plain stem is renamed', async () => {
  await withGenerator(async directory => {
    const months = ['y2026m11', 'y2026m12', 'y2027m01']
    await record(directory, partitionedSchema(months, { profiles_y2026m11: '{ Row: { id: string } }' }))
    await provide(directory, partitionedSchema(months, { profiles_y2026m12: '{ Row: { id: string } }' }))
    await assertCheckFails(directory)
  })
})

test('check fails when a dated table in another schema is renamed', async () => {
  await withGenerator(async directory => {
    const months = ['y2026m11', 'y2026m12', 'y2027m01']
    const graphqlTables = (month: string) => `{ edge_invocations: { Row: { id: number } }; edge_invocations_${month}: { Row: { id: number } } }`
    await record(directory, partitionedSchema(months, {}, graphqlTables('y2026m11')))
    await provide(directory, partitionedSchema(months, {}, graphqlTables('y2026m12')))
    await assertCheckFails(directory)
  })
})

test('check fails when a regular table field changes', async () => {
  await withGenerator(async directory => {
    await record(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01']))
    await provide(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01'], { profiles: '{ Row: { id: string } }' }))
    await assertCheckFails(directory)
  })
})

test('check fails when a partitioned parent table field changes', async () => {
  await withGenerator(async directory => {
    await record(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01']))
    await provide(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01'], { edge_invocations: '{ Row: { id: number; extra: string } }' }))
    await assertCheckFails(directory)
  })
})

test('check fails when a default partition field changes', async () => {
  await withGenerator(async directory => {
    await record(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01']))
    await provide(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01'], { edge_invocations_default: '{ Row: { id: number; extra: string } }' }))
    await assertCheckFails(directory)
  })
})

test('check fails when a single monthly partition field changes', async () => {
  await withGenerator(async directory => {
    await record(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01']))
    await provide(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01'], { edge_invocations_y2026m12: '{ Row: { id: number; extra: string } }' }))
    await assertCheckFails(directory)
  })
})

test('check fails when a single monthly partition diverges after a month boundary', async () => {
  await withGenerator(async directory => {
    await record(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01']))
    await provide(directory, partitionedSchema(['y2026m12', 'y2027m01', 'y2027m02'], { league_events_y2027m01: '{ Row: { id: number; extra: string } }' }))
    await assertCheckFails(directory)
  })
})

test('check fails when every monthly partition field changes', async () => {
  await withGenerator(async directory => {
    await record(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01']))
    const months = ['y2026m11', 'y2026m12', 'y2027m01']
    await provide(directory, partitionedSchema(months, Object.fromEntries(months.map(month => [`edge_invocations_${month}`, '{ Row: { id: number; extra: string } }']))))
    await assertCheckFails(directory)
  })
})

test('check fails when monthly partitions disappear for a partitioned table', async () => {
  await withGenerator(async directory => {
    await record(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01']))
    await provide(directory, partitionedSchema([]))
    await assertCheckFails(directory)
  })
})

test('check fails when monthly partitions are added for a new partitioned table', async () => {
  await withGenerator(async directory => {
    const months = ['y2026m11', 'y2026m12', 'y2027m01']
    const parent = { audit_log: '{ Row: { id: number } }' }
    await record(directory, partitionedSchema(months, parent))
    await provide(directory, partitionedSchema(months, {
      ...parent,
      ...Object.fromEntries(months.map(month => [`audit_log_${month}`, '{ Row: { id: number } }'])),
    }))
    await assertCheckFails(directory)
  })
})

test('check does not treat tables without a parent as monthly partitions', async () => {
  await withGenerator(async directory => {
    await record(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01'], { snapshot_y2026m11: '{ Row: { id: number } }' }))
    await provide(directory, partitionedSchema(['y2026m11', 'y2026m12', 'y2027m01'], { snapshot_y2026m12: '{ Row: { id: number } }' }))
    await assertCheckFails(directory)
  })
})

test('check does not treat invalid months as monthly partitions', async () => {
  await withGenerator(async directory => {
    const months = ['y2026m11', 'y2026m12', 'y2027m01']
    await record(directory, partitionedSchema(months, { edge_invocations_y2026m00: '{ Row: { id: number } }' }))
    await provide(directory, partitionedSchema(months, { edge_invocations_y2026m13: '{ Row: { id: number } }' }))
    await assertCheckFails(directory)
  })
})
