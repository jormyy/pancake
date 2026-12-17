import { describe, expect, it } from 'vitest'
import snapshotJson from './fixtures/pick-slot-snapshot.json'
import {
    lastTaxiYear,
    planRosters,
    playerValue,
    projectPickSlots,
    slotOddsToThirds,
    type RosterPlan,
    type SlotProjectionSnapshot,
    type SlotSnapshotFreeAgent,
    type SlotSnapshotPlayer,
} from '../src/picks/projectedSlots'

// A real 10-team league in week 9 of its first season, read from its public API on 2026-12-17 with team and
// player names removed: 7 weeks final, 9 weeks left, 239 rostered players (20 on IR, 26 on taxi), 150 picks.
const live = snapshotJson as SlotProjectionSnapshot
const copy = (): SlotProjectionSnapshot => structuredClone(live)
const pickIndex = (snapshot: SlotProjectionSnapshot, year: number, round: number, original: number) =>
    snapshot.picks.findIndex(pick => pick.year === year && pick.round === round && pick.original === original)
const bestPlayers = (snapshot: SlotProjectionSnapshot, team: number, count: number): SlotSnapshotPlayer[] =>
    snapshot.players.filter(player => player.team === team && player.location === 'active')
        .sort((a, b) => playerValue(b) - playerValue(a)).slice(0, count)

describe('projected pick slots', () => {
    // The feature's own example: a team that starts 0-7 should project to pick first next draft.
    it('projects the winless team first in this season\'s draft', () => {
        const result = projectPickSlots(live)
        expect(live.teams[0]).toMatchObject({ wins: 0, losses: 7 })
        expect(result.projectedSlot[pickIndex(live, 2027, 1, 0)]).toBe(1)
    })

    // The feature's rule: within a league each year has one first pick, one second and so on.
    it('gives each slot to exactly one team in every year and round', () => {
        const result = projectPickSlots(live)
        for (let year = 2027; year <= 2031; year++) {
            for (let round = 1; round <= 3; round++) {
                const slots = live.picks.flatMap((pick, i) => pick.year === year && pick.round === round ? [result.projectedSlot[i]] : [])
                expect(slots.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
            }
        }
    })

    // The approved plan: projected_slot_odds keeps every slot's chance for each pick.
    it('returns slot odds that sum to one for every pick', () => {
        const result = projectPickSlots(live)
        for (let i = 0; i < live.picks.length; i++) {
            const row = result.odds.subarray(i * 10, i * 10 + 10)
            expect(row.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12)
        }
    })

    // The league's rookie draft order: a snake draft reverses every second round.
    it('reverses the even rounds of a snake draft', () => {
        const result = projectPickSlots({ ...copy(), snake: true })
        for (let original = 0; original < 10; original++) {
            const first = result.projectedSlot[pickIndex(live, 2028, 1, original)]
            expect(result.projectedSlot[pickIndex(live, 2028, 2, original)]).toBe(11 - first)
            expect(result.projectedSlot[pickIndex(live, 2028, 3, original)]).toBe(first)
        }
    })

    // The ask covers injuries: a contender whose three best players miss the rest of the season picks earlier.
    it('moves a team earlier when its best players are out for the season', () => {
        const healthy = projectPickSlots(live)
        const injured = copy()
        for (const player of bestPlayers(injured, 7, 3)) Object.assign(player, { injury: 'out', returnDay: 365 })
        const pick = pickIndex(live, 2027, 1, 7)
        expect(projectPickSlots(injured).expected[pick]).toBeLessThan(healthy.expected[pick] - 1)
    })

    // The ask covers taxi: a taxi player cannot start this season but plays for the team from next season.
    it('leaves taxi players out of this season and counts them from next season', () => {
        const onTaxi = copy(), released = copy()
        for (const player of bestPlayers(onTaxi, 3, 2)) player.location = 'taxi'
        const dropped = new Set(bestPlayers(released, 3, 2))
        released.players = released.players.filter(player => !dropped.has(player))
        const taxi = projectPickSlots(onTaxi), gone = projectPickSlots(released)
        const thisSeason = pickIndex(live, 2027, 1, 3), nextSeason = pickIndex(live, 2028, 1, 3)
        expect(Array.from(taxi.odds.subarray(thisSeason * 10, thisSeason * 10 + 10)))
            .toEqual(Array.from(gone.odds.subarray(thisSeason * 10, thisSeason * 10 + 10)))
        expect(taxi.expected[nextSeason]).toBeGreaterThan(gone.expected[nextSeason] + 0.5)
    })

    // The ask covers player peaks: the same roster projects stronger in later years when it is young.
    it('ages rosters so a young core improves and an old one declines', () => {
        const young = copy(), old = copy()
        for (const player of young.players) if (player.team === 5) player.age = 21
        for (const player of old.players) if (player.team === 5) player.age = 33
        const pick = pickIndex(live, 2031, 1, 5)
        expect(projectPickSlots(young).expected[pick]).toBeGreaterThan(projectPickSlots(old).expected[pick] + 2)
    })

    // The approved plan: a traded pick lands where its original team finishes, and its rookie joins the new owner.
    it('keeps a traded pick on its original team\'s slot and gives its rookie to the owner', () => {
        const kept = projectPickSlots(live)
        const traded = copy()
        traded.picks[pickIndex(traded, 2027, 1, 0)].owner = 7
        const result = projectPickSlots(traded)
        const pick = pickIndex(live, 2027, 1, 0)
        expect(result.projectedSlot[pick]).toBe(kept.projectedSlot[pick])
        const winner2028 = pickIndex(live, 2028, 1, 7), loser2028 = pickIndex(live, 2028, 1, 0)
        expect(result.expected[winner2028]).toBeGreaterThan(kept.expected[winner2028])
        expect(result.expected[loser2028]).toBeLessThan(kept.expected[loser2028])
    })

    // The approved forecast: a season with no schedule yet is forecast, not settled. One team of 45-point players
    // outscores the league's typical 25 to 30 by about four times the spread, and one of 12-point players trails by as
    // much, so they land last and first; the eight live rosters between them are uncertain.
    it('ranks a season with no schedule yet by roster strength instead of a fixed order', () => {
        const unplayed = copy()
        unplayed.teams = unplayed.teams.map(() => ({ wins: 0, losses: 0, ties: 0, pointsFor: 0 }))
        unplayed.weeks = []
        for (const player of unplayed.players) {
            if (player.team === 0) Object.assign(player, { projection: 45, seasonPoints: 0, seasonGames: 0 })
            if (player.team === 9) Object.assign(player, { projection: 12, seasonPoints: 0, seasonGames: 0 })
        }
        const result = projectPickSlots(unplayed)
        expect(result.expected[pickIndex(unplayed, 2027, 1, 0)]).toBeGreaterThan(9)
        expect(result.expected[pickIndex(unplayed, 2027, 1, 9)]).toBeLessThan(2)
        for (let original = 1; original <= 8; original++) {
            const i = pickIndex(unplayed, 2027, 1, original)
            expect(Math.max(...result.odds.subarray(i * 10, i * 10 + 10))).toBeLessThan(0.95)
        }
    })

    // The league's draft order rule: lower win rate first, and on equal win rates more points per game first.
    it('settles last season\'s unused picks by its final standings', () => {
        const teams = [
            { wins: 9, losses: 7, ties: 0, pointsFor: 16000 },
            { wins: 4, losses: 12, ties: 0, pointsFor: 15000 },
            { wins: 4, losses: 12, ties: 0, pointsFor: 15500 },
        ]
        const snapshot: SlotProjectionSnapshot = {
            seasonYear: 2028, lastYear: 2028, rounds: 2, snake: false, starters: 10, teams, previousTeams: teams,
            nbaTeamsByDay: [], weeks: [], players: [],
            picks: [0, 1, 2].flatMap(original => [1, 2].map(round => ({ year: 2027, round, original, owner: original }))),
        }
        const result = projectPickSlots(snapshot)
        expect(Array.from(result.projectedSlot)).toEqual([3, 3, 2, 2, 1, 1])
        expect(Array.from(result.odds.subarray(0, 3))).toEqual([0, 0, 1])
    })
})

const GONE = 0, ACTIVE = 1, TAXI = 2
const place = (plan: RosterPlan, snapshot: SlotProjectionSnapshot, player: number, yearsOut: number) =>
    plan.status[(yearsOut - 1) * snapshot.players.length + player]
// Players whose value is exactly their projection: no games played yet.
const player = (location: SlotSnapshotPlayer['location'], projection: number, age: number, taxiLastYear: number | null = null): SlotSnapshotPlayer =>
    ({ team: 0, location, projection, seasonPoints: 0, seasonGames: 0, age, nbaTeam: null, injury: null, returnDay: null, taxiLastYear })
const freeAgent = (projection: number): SlotSnapshotFreeAgent => ({ projection, seasonPoints: 0, seasonGames: 0 })
const oneTeam = (players: SlotSnapshotPlayer[], freeAgents: SlotSnapshotFreeAgent[]): SlotProjectionSnapshot => ({
    seasonYear: 2027, lastYear: 2029, rounds: 1, snake: false, starters: 10, rosterSize: 20, freeAgents,
    teams: [0, 1].map(() => ({ wins: 0, losses: 0, ties: 0, pointsFor: 0 })), nbaTeamsByDay: [], weeks: [], players, picks: [],
})
const twentyActive = (perGame: number, age: number) => Array.from({ length: 20 }, () => player('active', perGame, age))

describe('taxi tenure', () => {
    // The ask: a taxi player leaves after the league's taxi seasons (two here) or once his career games pass
    // Pancake's 65-game rule. One team's three taxi players as the league stood on 2026-12-17, taxi since 2027.
    it('ends taxi time by the league\'s seasons or by the career game count, whichever comes first', () => {
        const tenure = { seasonYear: 2027, taxiStart: 2027, taxiMaxSeasons: 2 }
        // 24 of his team's 25 games, 57 left: he passes 65 career games this season.
        expect(lastTaxiYear({ ...tenure, careerGames: 24, seasonGames: 24, teamGamesPlayed: 25, teamGamesLeft: 57 })).toBe(2027)
        // 20 of 27, 55 left: about 59 career games by season's end, short of 65, so he stays one more season.
        expect(lastTaxiYear({ ...tenure, careerGames: 20, seasonGames: 20, teamGamesPlayed: 27, teamGamesLeft: 55 })).toBe(2028)
        // 7 of 28, 54 left: still short of 65 after next season, so again the two-season limit.
        expect(lastTaxiYear({ ...tenure, careerGames: 7, seasonGames: 7, teamGamesPlayed: 28, teamGamesLeft: 54 })).toBe(2028)
        // Without a seasons limit only the game count ends it: at 7 of 28 games he reaches 65 during 2029.
        expect(lastTaxiYear({ ...tenure, taxiMaxSeasons: null, careerGames: 7, seasonGames: 7, teamGamesPlayed: 28, teamGamesLeft: 54 })).toBe(2029)
        expect(lastTaxiYear({ ...tenure, taxiMaxSeasons: null, careerGames: null, seasonGames: 0, teamGamesPlayed: 0, teamGamesLeft: 82 })).toBeNull()
    })
})

describe('best legal roster in later seasons', () => {
    // The chosen floor: the tenth-best free agent's points a game. The fixture's tenth best of its 25 scored 613.08
    // points in 26 games with a 23.75 projection, blended over twelve games; its best, at 26.62, does not set it.
    it('sets the waiver floor from the tenth-best free agent', () => {
        const floor = (613.08 + 23.75 * 12) / 38
        expect(projectPickSlots(live, { sims: 1 }).waiverFloor).toBeCloseTo(floor, 12)
        expect(planRosters(live).waiverFloor).toBeCloseTo(floor, 12)
        expect(planRosters({ ...copy(), freeAgents: [freeAgent(24), freeAgent(20)] }).waiverFloor).toBe(20)
        expect(planRosters({ ...copy(), freeAgents: [] }).waiverFloor).toBe(0)
    })

    // The ask: hold every roster to the league's size, and no player stays on taxi past his taxi time.
    it('keeps every team within its roster size and nobody on taxi past his last taxi season', () => {
        const plan = planRosters(live)
        for (let yearsOut = 1; yearsOut <= 4; yearsOut++) {
            for (let team = 0; team < 10; team++) {
                const active = live.players.filter((p, i) => p.team === team && place(plan, live, i, yearsOut) === ACTIVE).length
                expect(active).toBeLessThanOrEqual(20)
            }
            live.players.forEach((p, i) => {
                if (p.taxiLastYear != null && live.seasonYear + yearsOut > p.taxiLastYear) expect(place(plan, live, i, yearsOut)).not.toBe(TAXI)
            })
        }
    })

    // The ask's example team: three rookies on taxi, one whose taxi time ends after this season (24 games played)
    // and two after next season (7 and 20 games). None projects near the 23.63 waiver floor, so none moves up.
    it('drops a real team\'s taxi rookies when their taxi time ends and keeps them until then', () => {
        const plan = planRosters(live)
        const taxi = live.players.flatMap((p, i) => p.team === 3 && p.location === 'taxi' ? [i] : [])
        const byGames = (games: number) => taxi.find(i => live.players[i].seasonGames === games)!
        expect(taxi).toHaveLength(3)
        expect(place(plan, live, byGames(24), 1)).toBe(GONE)
        expect(place(plan, live, byGames(7), 1)).toBe(TAXI)
        expect(place(plan, live, byGames(20), 1)).toBe(TAXI)
        expect(place(plan, live, byGames(7), 2)).toBe(GONE)
        expect(place(plan, live, byGames(20), 2)).toBe(GONE)
    })

    // The ask: anyone projected below the waiver floor gives way to a waiver player, such as a 7-point player.
    it('replaces an active player and a taxi player projected far below the waiver floor', () => {
        const players = [...twentyActive(40, 27), player('taxi', 7, 21, 2027)]
        players[19] = player('active', 7, 27)
        const withFloor = oneTeam(players, live.freeAgents!)
        const plan = planRosters(withFloor)
        expect(place(plan, withFloor, 19, 1)).toBe(GONE)
        expect(place(plan, withFloor, 20, 1)).toBe(GONE)
        const noFreeAgents = oneTeam(players.slice(0, 20), [])
        expect(place(planRosters(noFreeAgents), noFreeAgents, 19, 1)).toBe(ACTIVE)
    })

    // The ask: a promoted player who beats someone on the active roster takes his spot, and that player is dropped.
    it('moves up a taxi player who beats the last active player and drops that player', () => {
        const players = [...Array.from({ length: 20 }, (_, k) => player('active', 30 + k, 26)), player('taxi', 40, 22, 2028)]
        const snapshot = oneTeam(players, [freeAgent(10)])
        const plan = planRosters(snapshot)
        expect(place(plan, snapshot, 20, 1)).toBe(ACTIVE)
        expect(place(plan, snapshot, 0, 1)).toBe(GONE)
        expect(players.filter((_, i) => place(plan, snapshot, i, 1) === ACTIVE)).toHaveLength(20)
    })

    // The ask: a 36-and-older player may retire, and a taxi player can take his place when that beats a waiver.
    // At 37, 30 points a game ages to about 24.6, and his 11% chance of leaving brings that to 21.9, under a
    // 23-point 26-year-old at 23.2 who would otherwise trail him.
    it('lets a taxi player replace an old player likely to retire, unless a waiver player is better', () => {
        const players = [...twentyActive(40, 27), player('taxi', 23, 26, 2028)]
        players[19] = player('active', 30, 37)
        const noFreeAgents = oneTeam(players, [])
        const retire = planRosters(noFreeAgents)
        expect(place(retire, noFreeAgents, 20, 1)).toBe(ACTIVE)
        expect(place(retire, noFreeAgents, 19, 1)).toBe(GONE)
        const waiver = oneTeam(players, [freeAgent(24)])
        expect(place(planRosters(waiver), waiver, 20, 1)).toBe(TAXI)
    })

    // The ask: rookies get leeway because they develop. A 19-year-old at 18 points a game whose taxi time ends
    // trails a 25-point 27-year-old this coming season but passes him the season after, so he moves up.
    it('moves up a developing rookie on next season\'s value when his taxi time ends', () => {
        const players = [...twentyActive(40, 27), player('taxi', 18, 19, 2027)]
        players[19] = player('active', 25, 27)
        const snapshot = oneTeam(players, [])
        const plan = planRosters(snapshot)
        expect(place(plan, snapshot, 20, 1)).toBe(ACTIVE)
        expect(place(plan, snapshot, 19, 1)).toBe(GONE)
    })
})

describe('player value', () => {
    // The approved plan: season points blend with the projection as if the projection were 12 more games.
    it('blends season points with the projection over twelve games', () => {
        expect(playerValue({ projection: 30, seasonPoints: 500, seasonGames: 20 })).toBeCloseTo((500 + 30 * 12) / 32, 12)
        expect(playerValue({ projection: 30, seasonPoints: 0, seasonGames: 0 })).toBe(30)
    })

    // The ask covers injuries: Pancake projects 0 for a player sitting out, which is not what he scores back.
    // The fixture's 7-game rookie, out with a 0 projection, keeps his 3.29 average; a healthy 0 stays 0.
    it('values an injured player with a zero projection at his season average', () => {
        const injured = live.players.find(p => p.team === 3 && p.location === 'taxi' && p.seasonGames === 7)!
        expect(injured).toMatchObject({ injury: 'out', projection: 0, seasonPoints: 23.03 })
        expect(playerValue(injured)).toBeCloseTo(23.03 / 7, 12)
        expect(playerValue({ ...injured, injury: null })).toBeCloseTo(23.03 / 19, 12)
    })
})

describe('slot odds by thirds', () => {
    // The approved plan: in a 10-team draft slot 4 counts one third early and two thirds middle.
    it('splits a slot across the thirds of the draft it overlaps', () => {
        const slot = (n: number) => Array.from({ length: 10 }, (_, i) => i === n - 1 ? 1 : 0)
        const fourth = slotOddsToThirds(slot(4))
        expect(fourth.early).toBeCloseTo(1 / 3, 12)
        expect(fourth.mid).toBeCloseTo(2 / 3, 12)
        expect(fourth.late).toBe(0)
        const seventh = slotOddsToThirds(slot(7))
        expect(seventh.mid).toBeCloseTo(2 / 3, 12)
        expect(seventh.late).toBeCloseTo(1 / 3, 12)
        expect(slotOddsToThirds(slot(1))).toEqual({ early: 1, mid: 0, late: 0 })
    })
})
