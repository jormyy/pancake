import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { run } from '../../packages/pancake-cli/bin/pancake.mjs'
import { EDGE_ARTIFACT_DIGEST, RELEASE_COMMIT_SHA } from '../../supabase/functions/_shared/releaseMetadata'
import { game } from '../fixtures/stats-certification/okc-dal.json'

const health = { ok: true, service: 'pancake-supabase-api', runtime: 'supabase-edge', commitSha: RELEASE_COMMIT_SHA, edgeArtifactDigest: EDGE_ARTIFACT_DIGEST }
const image = readFileSync('assets/images/favicon.png')
const live = { version: 1, date: game.game_date, mode: 'public', capturedAt: Date.parse(game.updated_at) }

async function read(args: string[], response: Response) {
  let stdout = '', stderr = ''
  const code = await run([...args, '--json'], {
    stdout: { write: (value: string) => { stdout += value } },
    stderr: { write: (value: string) => { stderr += value } },
    env: { PANCAKE_API_URL: 'http://127.0.0.1:58921' }, fetch: async () => response,
  })
  return { code, stdout, stderr }
}

// A successful HTTP status must not put unusable data on the public CLI's stdout.
it.each([
  { args: ['games-today'], body: { games: [game, { ...game, away_score: '0' }] } },
  { args: ['live', '--date', live.date], body: { ...live, games: [null] } },
  { args: ['health'], body: { ...health, service: 'storage' } },
  { args: ['health'], body: { ok: true } },
  { args: ['headshot', '1641705'], body: image.subarray(0, 8) },
  { args: ['headshot', '1641705'], body: image.subarray(0, -12) },
])('rejects incomplete or unrelated $args responses', async ({ args, body }) => {
  const result = await read(args, Buffer.isBuffer(body) ? new Response(body) : Response.json(body))
  expect(result.code).toBe(7)
  expect(result.stdout).toBe('')
  expect(JSON.parse(result.stderr).error.code).toBe(7)
})

it('returns the recorded game, local release identity and complete PNG unchanged', async () => {
  for (const [command, body] of [['games-today', { games: [game] }], ['health', health]] as const) {
    const result = await read([command], Response.json(body))
    expect(JSON.parse(result.stdout)).toEqual(body)
  }
  const result = await read(['headshot', '1641705'], new Response(image))
  expect(JSON.parse(result.stdout)).toEqual({ contentType: 'image/png', base64: image.toString('base64') })
})
