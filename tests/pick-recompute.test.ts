import { afterEach, expect, it, vi } from 'vitest'
import input from './fixtures/pick-slot-input.json'
import { refreshPickWorkUnit, type Rpc } from '../supabase/functions/_shared/pickPredictionWork'
import * as engine from '../supabase/functions/_shared/projectedSlots'

// The cadence contract applies to the simulation, not the conditional save. Even a price-only retry
// must submit its new read time and source alongside odds from the same league snapshot.
const pick = input.picks.find(p => p.year === 2027 && p.round === 1)!
const pricing = {
    leagueId: input.leagueId, seasonYear: input.seasonYear, readAt: input.readAt, sourceVersion: 'values-1',
    teamCount: input.teams.length, membership: input.teams.map(team => team.id).join(','), futurePickYears: input.futurePickYears,
    previousStandings: false, picks: [{ id: pick.id, draftYear: pick.year, round: pick.round, slot: null,
        slotOdds: null, slotProjectedAt: null, bands: { early: 750.1, mid: 496.7, late: 391.4 } }],
}
const original = { ...input, pricing }
const readAt = new Date(Date.parse(input.readAt) + 1000).toISOString()
const repriced = { ...original, readAt, pricing: { ...pricing, readAt, sourceVersion: 'values-2' } }

async function publish(...reads: typeof original[]) {
    const saves: Record<string, unknown>[] = []
    const rpc: Rpc = async (name, args) => {
        if (name === 'get_pick_slot_inputs') return structuredClone(reads[saves.length])
        if (name !== 'save_pick_slot_refresh' || !args) throw new Error(`Unexpected operation: ${name}`)
        saves.push(args)
        return saves.length < reads.length ? { stale: 'source' } : { historyCurrent: true }
    }
    await refreshPickWorkUnit(rpc, { id: 41, kind: 'pick-slot-projections', league_id: input.leagueId, payload: {} }, null)
    return saves
}

afterEach(() => { vi.restoreAllMocks() })

it('reuses slot odds for a price-only retry but rebuilds after a roster change', async () => {
    const simulate = vi.spyOn(engine, 'projectPickSlots')
    const saves = await publish(original, repriced, { ...repriced, players: input.players.slice(1) })
    expect(simulate.mock.calls.map(([snapshot]) => snapshot.players.length)).toEqual([input.players.length, input.players.length - 1])
    expect(saves).toHaveLength(3)
    expect(saves[1]).toMatchObject({ p_read_at: readAt, p_source_version: 'values-2',
        p_projection_rows: saves[0].p_projection_rows, p_price_rows: [expect.objectContaining({ id: pick.id, slotProjectedAt: readAt })] })
})

it('saves empty coverage without simulating a league that has no unused picks', async () => {
    const simulate = vi.spyOn(engine, 'projectPickSlots')
    const saves = await publish({ ...original, picks: [], pricing: { ...pricing, picks: [] } })
    expect(simulate).not.toHaveBeenCalled()
    expect(saves).toMatchObject([{ p_project: true, p_projection_rows: [], p_price_rows: [] }])
})
