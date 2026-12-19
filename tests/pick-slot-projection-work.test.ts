import { describe, expect, it } from 'vitest'
import readingJson from './fixtures/pick-slot-input.json'
import snapshotJson from '../core/tests/fixtures/pick-slot-snapshot.json'
import { buildPickSlotRows, buildSlotSnapshot, type PickSlotInput } from '../supabase/functions/_shared/pickSlotProjectionWork'
import type { SlotProjectionSnapshot } from '../supabase/functions/_shared/projectedSlots'
import { buildDailyPickRefresh } from '../supabase/functions/_shared/pickPredictionWork'

// The same real 10-team league and day as the engine fixture, shaped as get_pick_slot_inputs returns it, with
// team, pick and league ids replaced. The engine fixture was converted from those pulls by a separate script,
// so the two agreeing checks the reader-to-engine mapping against an independent conversion.
const reading = readingJson as unknown as PickSlotInput
const engineFixture = snapshotJson as SlotProjectionSnapshot
const games = (pairs: number[]) => Array.from({ length: pairs.length / 2 }, (_, index) =>
    [pairs[2 * index], pairs[2 * index + 1]].sort((a, b) => a - b).join('-')).sort()
const playerKey = (player: SlotProjectionSnapshot['players'][number]) =>
    [player.team, player.location, player.projection, player.seasonGames, player.nbaTeam, player.injury, player.returnDay, player.nbaDraftNumber, player.taxiLastYear].join('|')

describe('daily pick slot job input', () => {
    it('maps a league reading onto the engine snapshot of the same day', () => {
        const snapshot = buildSlotSnapshot(reading)
        expect(snapshot.teams).toEqual(engineFixture.teams)
        expect(snapshot.lastYear).toBe(engineFixture.lastYear)
        expect(snapshot.rounds).toBe(engineFixture.rounds)
        expect(snapshot.nbaTeamsByDay).toEqual(engineFixture.nbaTeamsByDay)
        expect(snapshot.weeks.map(week => ({ firstDay: week.firstDay, lastDay: week.lastDay, games: games(week.pairs) })))
            .toEqual(engineFixture.weeks.map(week => ({ firstDay: week.firstDay, lastDay: week.lastDay, games: games(week.pairs) })))
        // The week in progress started before the reading's day, so its points so far count toward the result.
        expect(snapshot.weeks[0].scored).toEqual(engineFixture.weeks[0].scored)
        expect(snapshot.picks).toEqual(engineFixture.picks)
        expect(snapshot.players.map(playerKey).sort()).toEqual(engineFixture.players.map(playerKey).sort())
        const seasonPoints = (players: { seasonPoints: number }[]) => players.reduce((sum, player) => sum + player.seasonPoints, 0)
        expect(seasonPoints(snapshot.players)).toBeCloseTo(seasonPoints(engineFixture.players), 0)
        expect(snapshot.rosterSize).toBe(engineFixture.rosterSize)
        expect(snapshot.taxiSlots).toBe(engineFixture.taxiSlots)
        expect(snapshot.taxiSeasons).toBe(engineFixture.taxiSeasons)
        const agentKey = (agent: { projection: number | null; seasonGames: number }) => [agent.projection, agent.seasonGames].join('|')
        expect(snapshot.freeAgents!.map(agentKey)).toEqual(engineFixture.freeAgents!.map(agentKey))
        expect(seasonPoints(snapshot.freeAgents!)).toBeCloseTo(seasonPoints(engineFixture.freeAgents!), 0)
    })

    // An open swap reaches the engine with each team as its index in the reading's team order.
    it('maps an open pick swap onto team indices', () => {
        const swaps = [{ year: 2028, round: 1, holderId: reading.teams[3].id, counterpartyId: reading.teams[0].id }]
        expect(buildSlotSnapshot({ ...reading, swaps }).swaps).toEqual([{ year: 2028, round: 1, holder: 3, counterparty: 0 }])
    })

    // The approved plan: a pick's real slot replaces its projection once the league's draft order sets it. While last
    // season's rookie draft is under way, the reader gives each of its unused picks its place in the round; this
    // league has no finished season to order them by, so only that place can put them in the draft.
    it('saves last season\'s unused picks at their places in the assigned draft order', () => {
        const order = reading.teams.map((team, index) => ({
            id: `last-season-${index}`, year: 2026, round: 1, originalOwnerId: team.id, currentOwnerId: team.id, slot: 10 - index,
        }))
        expect(reading.previousTeams).toBeNull()
        const rows = buildPickSlotRows({ ...reading, picks: [...order, ...reading.picks] })
        expect(order.map(pick => rows.find(row => row.id === pick.id))).toEqual(order.map(pick => ({
            id: pick.id, slot: pick.slot, odds: Array.from({ length: 10 }, (_, slot) => slot + 1 === pick.slot ? 1 : 0),
        })))
    })

    // The feature's own example and the save function's contract: the winless team's own next first projects to 1.01,
    // and every unused pick gets one row with a chance for each of the league's slots.
    it('writes one row per unused pick and projects the winless team\'s next first to 1.01', () => {
        const rows = buildPickSlotRows(reading)
        expect(rows.map(row => row.id)).toEqual(reading.picks.map(pick => pick.id))
        for (const row of rows) {
            expect(row.odds).toHaveLength(10)
            expect(row.odds.reduce((sum, odds) => sum + odds, 0)).toBeCloseTo(1, 6)
        }
        const winless = reading.teams.find(team => team.wins === 0 && team.losses === 7)!
        const nextFirst = reading.picks.find(pick => pick.year === 2027 && pick.round === 1 && pick.originalOwnerId === winless.id)!
        expect(rows.find(row => row.id === nextFirst.id)?.slot).toBe(1)
    })

    it('leaves picks past the league\'s future pick years without a row', () => {
        const rows = buildPickSlotRows({ ...reading, futurePickYears: 2 })
        expect(new Set(rows.map(row => reading.picks.find(pick => pick.id === row.id)!.year))).toEqual(new Set([2027, 2028]))
    })

    // The approved refresh prices from the odds it just simulated, preserves real-slot history, and explicitly clears
    // a projected pick omitted by the current input rather than publishing a stale intermediate price.
    it('pairs new slot odds with matching prices and preserves real-slot historical pricing', () => {
        const removed = reading.picks.find(pick => pick.year === 2031)!
        const modeled = reading.picks[0]
        const pricing = {
            leagueId: reading.leagueId, seasonYear: reading.seasonYear, readAt: reading.readAt, sourceVersion: 'source',
            teamCount: 10, membership: 'ten-members', futurePickYears: 1, previousStandings: false,
            picks: [
                { id: modeled.id, draftYear: modeled.year, round: modeled.round, slot: null, slotOdds: null,
                    slotProjectedAt: null, bands: { early: 750.1, mid: 496.7, late: 391.4 } },
                { id: 'used-real-slot', draftYear: 2026, round: 1, slot: 9, slotOdds: null,
                    slotProjectedAt: null, bands: { early: 750.1, mid: 496.7, late: 391.4 } },
                { id: removed.id, draftYear: removed.year, round: removed.round, slot: null,
                    slotOdds: [0.5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0], slotProjectedAt: '2026-12-16T10:00:00+00:00',
                    bands: { early: 750.1, mid: 496.7, late: 391.4 } },
            ],
        }
        const refreshed = { ...reading, futurePickYears: 1, pricing }
        const { projectionRows, priceRows } = buildDailyPickRefresh(refreshed)
        expect(priceRows.find(row => row.id === modeled.id)).toMatchObject({ priced: true, slotProjectedAt: reading.readAt,
            odds: expect.objectContaining({ early: expect.any(Number), mid: expect.any(Number), late: expect.any(Number) }) })
        expect(priceRows.find(row => row.id === 'used-real-slot')).toMatchObject({ priced: true, slot: 9,
            odds: { early: 0, mid: 0, late: 1 }, value: 391.4, slotProjectedAt: null })
        expect(priceRows.some(row => row.id === removed.id)).toBe(false)
        expect(projectionRows.some(row => row.id === removed.id)).toBe(false)
    })

    // The ask: the projection refreshes every day, from current injuries and the schedule. The next day's reading of
    // this league rules the 4-3 third team's three best players out past the season, or postpones the next four
    // weeks of games for the NBA team carrying most of its points, which still plays after them; either way its own
    // 2027 first projects earlier. The job keeps nothing between runs, so the new day projects the same after the
    // old day as it does on its own.
    it('moves a team\'s pick on the next day\'s run after an injury or a postponed schedule, keeping nothing from the day before', () => {
        const team = reading.teams[2]
        expect(team).toMatchObject({ wins: 4, losses: 3 })
        const pick = reading.picks.find(pick => pick.year === 2027 && pick.round === 1 && pick.originalOwnerId === team.id)!.id
        const expectedSlot = (rows: { id: string; odds: number[] }[]) => rows.find(row => row.id === pick)!.odds.reduce((sum, odds, slot) => sum + odds * (slot + 1), 0)
        const active = reading.players.filter(player => player.memberId === team.id && player.location === 'active')
            .sort((a, b) => (b.perGame ?? 0) - (a.perGame ?? 0))
        const best = new Set(active.slice(0, 3))
        const injured = { ...reading, players: reading.players.map(player => best.has(player) ? { ...player, injuryStatus: 'Out', returnDate: '2027-06-30' } : player) }
        const pointsBy = new Map<string, number>()
        for (const player of active) if (player.nbaTeam) pointsBy.set(player.nbaTeam, (pointsBy.get(player.nbaTeam) ?? 0) + (player.perGame ?? 0))
        const [carrier] = [...pointsBy].sort((a, b) => b[1] - a[1])[0]
        const fourWeeksOn = Date.parse(reading.today) + 28 * 86_400_000
        const postponed = { ...reading, games: reading.games.filter(([date, home, away]) => (home !== carrier && away !== carrier) || Date.parse(date) >= fourWeeksOn) }
        expect(postponed.games.some(([, home, away]) => home === carrier || away === carrier)).toBe(true)

        const injuredDay = buildPickSlotRows(injured)
        const dayBefore = buildPickSlotRows(reading)
        expect(buildPickSlotRows(injured)).toEqual(injuredDay)
        expect(expectedSlot(injuredDay)).toBeLessThan(expectedSlot(dayBefore))
        expect(expectedSlot(buildPickSlotRows(postponed))).toBeLessThan(expectedSlot(dayBefore))
    })
})
