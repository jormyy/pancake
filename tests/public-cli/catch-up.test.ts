import { describe, expect, it } from 'vitest'
import { createPublicHandler, publicContract } from '../../supabase/functions/api/public/handler'
import { publicValue } from '../../supabase/functions/api/public/policy'
import { run } from '../../packages/pancake-cli/bin/pancake.mjs'
import fixture from '../fixtures/public-cli/league-v2.json'

const league = '11111111-1111-4111-8111-111111111111'
const added = ['player-games', 'nba-games', 'player-season-totals', 'player-windows', 'weekly-standings', 'weeks', 'league-history',
  'playoff-bracket', 'playoff-seeds', 'season-settings', 'dynasty-rankings', 'dynasty-pick-values', 'pick-values', 'draft-order',
  'draft-swaps', 'trade-terms', 'rookie-prospects'] as const

function handler() {
  return createPublicHandler({ admit: async () => ({ status: 200 }), read: async (_league, resource) => ({
    status: 200, items: fixture.resources[resource].items, hasMore: false,
  }) }, () => 0)
}

async function invoke(args: string[]) {
  let stdout = '', stderr = ''
  const code = await run(args, { stdout: { isTTY: false, write: (value: string) => { stdout += value } }, stderr: { write: (value: string) => { stderr += value } }, env: {} })
  return { code, stdout, stderr }
}

describe('public read catch-up', () => {
  it.each(added)('%s has a contract, a fixture item and a readable page', async resource => {
    const shape = publicContract.resources[resource].properties.items.items
    expect(publicValue(fixture.resources[resource].items[0], shape)).toEqual(fixture.resources[resource].items[0])
    const response = (await handler()(new Request(`http://localhost/public/v2/${resource}?league=${league}`), `/public/v2/${resource}`))!
    expect(response.status).toBe(200)
    expect((await response.json()).items).toHaveLength(1)
  })

  it('rejects invalid window and date filters before reading', async () => {
    for (const [resource, query] of [['player-windows', 'days=3'], ['nba-games', 'date=2026-1-1'], ['nba-games', 'date=not-a-date'], ['nba-games', 'date=2026-02-30']]) {
      const response = (await handler()(new Request(`http://localhost/public/v2/${resource}?league=${league}&${query}`), `/public/v2/${resource}`))!
      expect(response.status).toBe(400)
    }
    for (const [resource, query] of [['player-windows', 'days=7'], ['player-windows', 'days=15'], ['nba-games', 'date=2026-12-11']]) {
      const response = (await handler()(new Request(`http://localhost/public/v2/${resource}?league=${league}&${query}`), `/public/v2/${resource}`))!
      expect(response.status).toBe(200)
    }
  })

  it('validates the new options locally', async () => {
    expect((await invoke(['player-windows', '--league', league, '--days', '3', '--fixture', 'tests/fixtures/public-cli/league-v2.json'])).code).toBe(2)
    expect((await invoke(['nba-games', '--league', league, '--date', '2026-1-1', '--fixture', 'tests/fixtures/public-cli/league-v2.json'])).code).toBe(2)
    expect((await invoke(['nba-games', '--league', league, '--date', '2026-02-30', '--fixture', 'tests/fixtures/public-cli/league-v2.json'])).code).toBe(2)
    expect((await invoke(['teams', '--league', league, '--days', '7', '--fixture', 'tests/fixtures/public-cli/league-v2.json'])).code).toBe(2)
    expect((await invoke(['player-windows', '--league', league, '--days', '7', '--fixture', 'tests/fixtures/public-cli/league-v2.json'])).code).toBe(0)
  })
})
