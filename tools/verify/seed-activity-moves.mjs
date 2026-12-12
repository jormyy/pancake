#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { requireLocal } from './run.mjs'

const dir = path.resolve(process.argv[2] ?? '')
const run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
assert.equal(run.dir, dir)
assert.ok(run.readyAt && !run.cleanedAt, 'Seed a ready run before cleanup')
requireLocal(run.url)
const env = JSON.parse(await readFile(path.join(dir, 'local-env.json'), 'utf8'))
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(env.SUPABASE_DB_URL).hostname))
const fixture = JSON.parse(await readFile(path.join(dir, 'fixture.json'), 'utf8'))
await assert.rejects(access(path.join(dir, 'activity-moves.json')), 'Activity moves are already seeded on this run')

const q = (value) => `'${String(value).replaceAll("'", "''")}'`
const sql = (statement) =>
    execFileSync('psql', [env.SUPABASE_DB_URL, '-XqAt', '-v', 'ON_ERROR_STOP=1'], {
        input: statement,
        encoding: 'utf8',
    }).trim()

const moves = [
    { label: 'myClaim', memberId: fixture.memberId, type: 'waiver_add', minutesAgo: 1 },
    { label: 'myDrop', memberId: fixture.memberId, type: 'fa_drop', minutesAgo: 2 },
    { label: 'otherClaim', memberId: fixture.otherMemberId, type: 'waiver_add', minutesAgo: 3 },
    { label: 'otherDrop', memberId: fixture.otherMemberId, type: 'waiver_drop', minutesAgo: 4 },
]

const players = JSON.parse(sql(`
SELECT json_agg(json_build_object('playerId', p.id, 'playerName', p.display_name) ORDER BY p.display_name)
FROM (
  SELECT id, display_name FROM public.players
  WHERE display_name IS NOT NULL AND id <> ${q(fixture.freePlayerId)}
    AND id NOT IN (SELECT player_id FROM public.roster_transactions WHERE league_id = ${q(fixture.leagueId)})
  ORDER BY display_name LIMIT ${moves.length}
) p;`))
assert.equal(players?.length, moves.length, 'Need four distinct players')

const rows = moves.map((move, i) => ({ ...move, ...players[i] }))
const inserted = JSON.parse(sql(`
WITH ins AS (
  INSERT INTO public.roster_transactions (league_id, league_season_id, member_id, player_id, transaction_type, occurred_at)
  VALUES ${rows.map((r) => `(${q(fixture.leagueId)}, ${q(fixture.seasonId)}, ${q(r.memberId)}, ${q(r.playerId)}, ${q(r.type)}, now() - interval '${r.minutesAgo} minutes')`).join(',\n  ')}
  RETURNING id, player_id, member_id, transaction_type
)
SELECT json_agg(row_to_json(ins)) FROM ins;`))
assert.equal(inserted.length, moves.length)

const teams = JSON.parse(sql(`
SELECT json_object_agg(id, team_name) FROM public.league_members WHERE id IN (${q(fixture.memberId)}, ${q(fixture.otherMemberId)});`))
const result = Object.fromEntries(rows.map((r) => [r.label, {
    playerId: r.playerId,
    playerName: r.playerName,
    transactionType: r.type,
    memberId: r.memberId,
    teamName: teams[r.memberId],
    profilePath: `/player/${r.playerId}`,
}]))

await writeFile(path.join(dir, 'activity-moves.json'), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify(result, null, 2))
