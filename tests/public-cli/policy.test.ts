import { expect, it } from 'vitest'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkModel } from '../../tools/verify/public-model.mjs'
import { generate } from '../../tools/verify/public-policy.mjs'
import { verifyInstalled } from '../e2e/public-cli-v2.mjs'
import { verifyLive } from '../e2e/public-cli.mjs'

const migration = 'supabase/migrations/20270112000100_public_pick_slot_fields.sql'

it('checks the bounded visibility model',()=>{expect(checkModel().checks).toBeGreaterThan(15000)})
it('checks generated SQL and contracts against the policy', async () => {
  await expect(generate(true)).resolves.toContain(migration)
})

it('regenerates only the current private reader when the league projection changes', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'pancake-projection-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const league = 'supabase/sql/functions/by-name/public/get_league_projection_rows.sql'
  const reader = 'supabase/sql/functions/by-name/private/public_projection_rows.sql'
  const baseline = 'supabase/migrations/20270101000000_public_read_catch_up.sql'
  const shiftDate = (sql: string) => sql.replace('COALESCE(p_game_date,', 'COALESCE(p_game_date + 1,')
  for (const input of [league, baseline, 'supabase/functions/api/public/policy.json']) {
    const source = await readFile(input, 'utf8')
    await mkdir(dirname(join(root, input)), { recursive: true })
    await writeFile(join(root, input), input === league ? shiftDate(source) : source)
  }
  const changed = []
  for (const file of await generate(false, root)) {
    if (!(await readFile(join(root, file))).equals(await readFile(file))) changed.push(file)
  }
  expect(changed).toEqual([reader])

  await writeFile(join(root, migration), shiftDate(await readFile(migration, 'utf8')))
  await expect(generate(true, root)).rejects.toThrow(`Stale public artifact: ${migration}`)
  await copyFile(migration, join(root, migration))
  await copyFile(league, join(root, league))
  await expect(generate(true, root)).rejects.toThrow(`Stale public artifact: ${reader}`)
})

it('keeps the pick-slot release independent of current public filters and detects reader drift', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'pancake-public-filter-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const policy = 'supabase/functions/api/public/policy.json'
  const reader = 'supabase/sql/functions/by-name/public/public_read_v2.sql'
  const rollback = 'supabase/rollbacks/20270112000100_public_pick_slot_fields.sql'
  for (const input of [policy, 'supabase/sql/functions/by-name/public/get_league_projection_rows.sql',
    'supabase/migrations/20270101000000_public_read_catch_up.sql']) {
    await mkdir(dirname(join(root, input)), { recursive: true })
    await copyFile(input, join(root, input))
  }
  const changed = JSON.parse(await readFile(policy, 'utf8'))
  changed.resources['playoff-bracket'].filters.team = ['homeTeamId']
  await writeFile(join(root, policy), JSON.stringify(changed))
  const differences = []
  for (const file of await generate(false, root)) {
    if (!(await readFile(join(root, file))).equals(await readFile(file))) differences.push(file)
  }
  expect(differences.sort()).toEqual(['packages/pancake-cli/schemas/options-v2.json', reader])
  for (const file of [migration, rollback, reader]) {
    const original = await readFile(join(root, file), 'utf8')
    await writeFile(join(root, file), original.replace('m.end_week_number,', 'm.week_number,'))
    await expect(generate(true, root)).rejects.toThrow(`Stale public artifact: ${file}`)
    await writeFile(join(root, file), original)
  }
  await expect(generate(true, root)).resolves.toContain(reader)
})

it('runs the installed executable for every resource',async()=>{await verifyInstalled()},15000)
it('requires explicit live-read authorization outside loopback',async()=>{
  await expect(verifyLive('https://example.invalid','11111111-1111-4111-8111-111111111111')).rejects.toThrow()
})

it('keeps database admission out of the read-only data function',async()=>{
  const read=await readFile('supabase/sql/functions/by-name/public/public_read_v2.sql','utf8')
  const admission=await readFile('supabase/sql/functions/by-name/public/public_admit_read.sql','utf8')
  expect(read).toContain('LANGUAGE plpgsql STABLE SECURITY DEFINER')
  expect(read).not.toMatch(/public_api_buckets|public_admit_read|INSERT INTO|UPDATE public|DELETE FROM/)
  expect(admission).not.toContain("VALUES('global'")
  expect(admission).toContain('reads<240')
})
