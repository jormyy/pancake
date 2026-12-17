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
const player = (location: SlotSnapshotPlayer['location'], projection: number, age: number | null, taxiLastYear: number | null = null): SlotSnapshotPlayer =>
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

// A league with no games yet whose teams differ only in their rosters, every player of unknown age, so a season's
// order follows from roster strength and each test changes one team's rookies. Teams 2 and up hold 80-point
// players: they always draft last and no rookie ever makes their roster, so a pick they own adds nobody.
const squad = (count: number, perGame: number) => Array.from({ length: count }, () => player('active', perGame, null))
const prospects = (count: number, perGame: number) => Array.from({ length: count }, () => player('taxi', perGame, null, 2030))
const league = (rosters: SlotSnapshotPlayer[][], rounds: number, snake = false): SlotProjectionSnapshot => ({
    seasonYear: 2027, lastYear: 2030, rounds, snake, starters: 10, rosterSize: 20, taxiSlots: 3, taxiSeasons: 2, freeAgents: [],
    teams: rosters.map(() => ({ wins: 0, losses: 0, ties: 0, pointsFor: 0 })), nbaTeamsByDay: [], weeks: [],
    players: rosters.flatMap((roster, team) => roster.map(p => ({ ...p, team }))),
    picks: [2027, 2028, 2029, 2030].flatMap(year => Array.from({ length: rounds }, (_, r) => r + 1)
        .flatMap(round => rosters.map((_, original) => ({ year, round, original, owner: original })))),
})
const giveTo = (snapshot: SlotProjectionSnapshot, year: number, round: number, original: number, owner: number) => {
    const copy = structuredClone(snapshot)
    copy.picks[pickIndex(copy, year, round, original)].owner = owner
    return copy
}
const sameOdds = (a: SlotProjectionSnapshot, b: SlotProjectionSnapshot) =>
    expect(Array.from(projectPickSlots(a).odds)).toEqual(Array.from(projectPickSlots(b).odds))

describe('projected rookies', () => {
    // The ask: every roster is held to the league's size and a promoted player drops whoever he beats. Team 0 has one
    // 10-point player among 44s; its two 2027 rookies (27 and 23 points) both beat him, but once the first takes his
    // place the second ranks 21st and adds nothing, as if he had gone to a team with no room. With a second
    // 10-point player there is room for both, and the second rookie counts. With four 10-point players and all six
    // 2027 picks, the three 27-point first-rounders and one 23-point second-rounder fill the four spots, and the
    // other two second-rounders add nothing: no more than one rookie counts per spot, however many there are.
    it('fits competing rookies into the roster spots there are, one rookie per spot', () => {
        const oneSpot = league([[...squad(19, 44), player('active', 10, null)], squad(20, 43), squad(20, 80)], 2)
        sameOdds(oneSpot, giveTo(oneSpot, 2027, 2, 0, 2))
        const twoSpots = league([[...squad(18, 44), ...squad(2, 10)], squad(20, 42), squad(20, 80)], 2)
        const roomless = projectPickSlots(giveTo(twoSpots, 2027, 2, 0, 2))
        const pick = pickIndex(twoSpots, 2028, 1, 0)
        expect(projectPickSlots(twoSpots).expected[pick]).toBeGreaterThan(roomless.expected[pick])
        let allSix = league([[...squad(16, 44), ...squad(4, 10)], squad(20, 42), squad(20, 80)], 2)
        for (const round of [1, 2]) for (const original of [1, 2]) allSix = giveTo(allSix, 2027, round, original, 0)
        const bestFour = giveTo(giveTo(allSix, 2027, 2, 1, 2), 2027, 2, 2, 2)
        sameOdds(allSix, bestFour)
        const bestThree = projectPickSlots(giveTo(bestFour, 2027, 2, 0, 2))
        expect(projectPickSlots(bestFour).expected[pick]).toBeGreaterThan(bestThree.expected[pick])
    })

    // The ask: new picks go to taxi, taxi is limited to the league's seats, and a dropped player stays gone. The
    // seats go to the best prospects by the better of this season's value and next. Team 0's three taxi seats hold
    // 34-point prospects (32.98 in 2028, 31.99 a season later) that never pass its 36-point roster; its 2027
    // first-rounder (27 points in 2028, 32.4 a season later) ranks below them, finds no seat and is dropped, so he adds
    // nothing even in 2030, when his 35.1 would beat the 32.86 roster: as if he had gone to a team with no room. With
    // a seat free he waits on taxi and moves up in 2030.
    it('drops a rookie with no taxi seat for good and moves up a seated one once he beats the roster', () => {
        const full = league([[...squad(20, 36), ...prospects(3, 34)], squad(20, 30), squad(20, 80)], 2)
        sameOdds(full, giveTo(full, 2027, 1, 0, 2))
        const seat = league([[...squad(20, 36), ...prospects(2, 34)], squad(20, 30), squad(20, 80)], 2)
        const pick = pickIndex(full, 2030, 1, 0)
        expect(projectPickSlots(seat).expected[pick]).toBeGreaterThan(projectPickSlots(full).expected[pick])
    })

    // The ask: this year's picks go straight to taxi, where they develop or get replaced by next year's draft. With one
    // taxi seat, team 0's 2027 second-rounder (23 points in 2028, 27.6 in 2029, 29.9 in 2030) holds it until its 2028
    // first-rounder arrives in 2029 at 27 with 32.4 to come, which beats his 29.9 to keep the seat: the older rookie is
    // dropped for good, so giving him away changes nothing. Without the newer rookie he keeps the seat and moves up
    // in 2030 past the 27.38 roster, so then he counts.
    it('gives a taxi seat to a better rookie from the next draft and drops the one he replaces', () => {
        const oneSeat = { ...league([squad(20, 30), squad(20, 30), squad(20, 80)], 2), taxiSlots: 1 }
        const bothClasses = giveTo(giveTo(oneSeat, 2027, 1, 0, 2), 2028, 2, 0, 2)
        sameOdds(bothClasses, giveTo(bothClasses, 2027, 2, 0, 2))
        const olderOnly = giveTo(bothClasses, 2028, 1, 0, 2)
        const pick = pickIndex(oneSeat, 2030, 1, 0)
        expect(projectPickSlots(olderOnly).expected[pick]).toBeGreaterThan(projectPickSlots(giveTo(olderOnly, 2027, 2, 0, 2)).expected[pick])
    })

    // The ask: a taxi player replaced by a better prospect is gone for good. Team 0's one taxi seat holds a 19-year-old
    // at 22 points whose taxi time ends after 2028. In 2028 his better value is 30.55 and team 0's 2027 first-rounder's
    // is 32.4, so the rookie takes the seat and the prospect goes. He must not come back in 2029 on his 34.68 to push out
    // a 33.40 veteran, so team 0 projects exactly as if it never had him.
    it('cuts a taxi player for good once a better rookie takes his seat', () => {
        const oneSeat = { ...league([squad(20, 35.5), squad(20, 35.5), squad(20, 80)], 1), taxiSlots: 1 }
        sameOdds({ ...oneSeat, players: [...oneSeat.players, player('taxi', 22, 19, 2028)] }, oneSeat)
    })

    // The ask: rookies get leeway because they develop. With one taxi season, team 0's 2027 first-rounder must move up
    // or go in 2029: his 32.4 then trails the 33.40 roster, but his 35.1 the season after beats it, so he moves up and
    // the player he beat goes, which leaves team 0 weaker in 2029. He stays though he ranks last, and in 2030 his 35.1
    // leads the 32.40 roster, so team 0 is stronger then than without him.
    it('keeps a rookie who moves up on next season\'s value on the roster while he trails it', () => {
        const oneTaxiSeason = { ...league([squad(20, 35.5), squad(20, 35.5), squad(20, 80)], 1), taxiSeasons: 1 }
        const without = projectPickSlots(giveTo(oneTaxiSeason, 2027, 1, 0, 2))
        const withRookie = projectPickSlots(oneTaxiSeason)
        const in2029 = pickIndex(oneTaxiSeason, 2029, 1, 0), in2030 = pickIndex(oneTaxiSeason, 2030, 1, 0)
        expect(withRookie.expected[in2029]).toBeLessThan(without.expected[in2029])
        expect(withRookie.expected[in2030]).toBeGreaterThan(without.expected[in2030])
    })

    // The ask: a rookie gets leeway to develop, and the better player keeps the place. With no taxi seats, team 0's one
    // opening above the 26-point waiver floor goes to its 2027 first-rounder (27 points in 2028, 32.4 a season later);
    // its second-rounder (23, then 27.6) is worse both seasons, so he never takes the place and giving him away changes
    // nothing.
    it('keeps the better of two rookies competing for one opening', () => {
        const opening = { ...league([squad(19, 44), squad(20, 43), squad(20, 80)], 2), taxiSlots: 0, freeAgents: [freeAgent(26)] }
        sameOdds(opening, giveTo(opening, 2027, 2, 0, 2))
    })

    // The ask: picks of previous years count. Last season's unused picks join their drafters' taxi this season in the
    // slot last season's final standings give them. Team 0 finished last, so its unused 2026 first-rounder is the
    // first pick: 32.4 points in 2028, past team 0's 29.1 roster, so team 0 is stronger in 2028 than when the pick is
    // the 80-point team's.
    it('adds last season\'s unused picks to their drafters\' rosters', () => {
        const previousTeams = [[2, 14], [8, 8], [14, 2]].map(([wins, losses]) => ({ wins, losses, ties: 0, pointsFor: 1 }))
        const unused = { ...league([squad(20, 30), squad(20, 30), squad(20, 80)], 1), previousTeams }
        unused.picks = [...[0, 1, 2].map(original => ({ year: 2026, round: 1, original, owner: original })), ...unused.picks]
        const pick = pickIndex(unused, 2028, 1, 0)
        expect(projectPickSlots(unused).expected[pick]).toBeGreaterThan(projectPickSlots(giveTo(unused, 2026, 1, 0, 2)).expected[pick])
    })

    // The ask: new picks go to taxi, which holds only the league's seats. Team 0 owns two of last season's unused
    // first-rounders (27 points this season, 32.4 the next) and has one taxi seat behind a full 30-point roster, so one
    // rookie takes the seat and the other is dropped when drafted: team 0 projects as if it had only one of them. A seat
    // a rookie drafted earlier already holds counts too: behind a 34-point prospect the one rookie is dropped.
    it('seats last season\'s unused picks only up to the league\'s taxi seats', () => {
        const previousTeams = [[2, 14], [8, 8], [14, 2]].map(([wins, losses]) => ({ wins, losses, ties: 0, pointsFor: 1 }))
        const oneSeat = { ...league([squad(20, 30), squad(20, 30), squad(20, 80)], 1), taxiSlots: 1, previousTeams }
        oneSeat.picks = [...[0, 1, 2].map(original => ({ year: 2026, round: 1, original, owner: original })), ...oneSeat.picks]
        const both = giveTo(oneSeat, 2026, 1, 1, 0)
        sameOdds(both, giveTo(both, 2026, 1, 1, 2))
        const seated = { ...oneSeat, players: [...oneSeat.players, ...prospects(1, 34).map(prospect => ({ ...prospect, team: 0 }))] }
        sameOdds(seated, giveTo(seated, 2026, 1, 0, 2))
    })

    // The approved plan: a pick's real slot replaces its projection once the league's draft order sets it. Last season's
    // unused picks sit in their assigned slots (team 0 third, team 1 first, team 2 second) even with no final standings,
    // the assigned order wins over standings that would put team 0 first, and team 0's rookie still joins its roster.
    it('places last season\'s unused picks by the assigned draft order once it exists', () => {
        const assigned = league([squad(20, 30), squad(20, 30), squad(20, 80)], 1)
        assigned.picks = [...[3, 1, 2].map((slot, original) => ({ year: 2026, round: 1, original, owner: original, slot })), ...assigned.picks]
        const result = projectPickSlots(assigned)
        expect(Array.from(result.odds.subarray(0, 9))).toEqual([0, 0, 1, 1, 0, 0, 0, 1, 0])
        const previousTeams = [[2, 14], [8, 8], [14, 2]].map(([wins, losses]) => ({ wins, losses, ties: 0, pointsFor: 1 }))
        sameOdds({ ...assigned, previousTeams }, assigned)
        const pick = pickIndex(assigned, 2028, 1, 0)
        expect(result.expected[pick]).toBeGreaterThan(projectPickSlots(giveTo(assigned, 2026, 1, 0, 2)).expected[pick])
    })

    // The swap rule holds for last season's unused picks too. Team 0, last season's best team, holds a swap with team
    // 1, its worst, so team 0 drafts the first pick's 27-point rookie instead of the fourth pick's 23, exactly as if
    // the two picks had been traded; team 0's open spots make the difference count.
    it('runs a swap on last season\'s unused pick by last season\'s standings', () => {
        const previousTeams = [[14, 2], [2, 14], [8, 8], [9, 7]].map(([wins, losses]) => ({ wins, losses, ties: 0, pointsFor: 1 }))
        const unused = { ...league([[...squad(18, 44), ...squad(2, 10)], squad(20, 41.8), squad(20, 80), squad(20, 80)], 1), previousTeams }
        unused.picks = [...[0, 1, 2, 3].map(original => ({ year: 2026, round: 1, original, owner: original })), ...unused.picks]
        const exchanged = giveTo(giveTo(unused, 2026, 1, 0, 1), 2026, 1, 1, 0)
        sameOdds({ ...unused, swaps: [{ year: 2026, round: 1, holder: 0, counterparty: 1 }] }, exchanged)
        expect(Array.from(projectPickSlots(exchanged).odds)).not.toEqual(Array.from(projectPickSlots(unused).odds))
    })

    // The approved plan: an open swap runs as private.resolve_rookie_pick_swaps does, so the holder drafts the
    // counterparty's rookie when that pick comes first, and neither pick's slot moves. The winless team's 2027
    // first comes before the unbeaten team's, so with the swap the unbeaten team drafts the better rookie.
    it('gives a swap holder the earlier pick\'s rookie without moving either pick\'s slot', () => {
        const plain = projectPickSlots(live)
        const swapped = projectPickSlots({ ...copy(), swaps: [{ year: 2027, round: 1, holder: 7, counterparty: 0 }] })
        live.picks.forEach((pick, i) => {
            if (pick.year === 2027) expect(Array.from(swapped.odds.subarray(i * 10, i * 10 + 10))).toEqual(Array.from(plain.odds.subarray(i * 10, i * 10 + 10)))
        })
        expect(swapped.expected[pickIndex(live, 2028, 1, 7)]).toBeGreaterThan(plain.expected[pickIndex(live, 2028, 1, 7)])
        expect(swapped.expected[pickIndex(live, 2028, 1, 0)]).toBeLessThan(plain.expected[pickIndex(live, 2028, 1, 0)])
    })

    // The swap rule: it runs only while the holder still owns his own pick.
    it('ignores a swap whose holder has traded his own pick away', () => {
        const traded = giveTo(live, 2027, 1, 7, 5)
        sameOdds({ ...traded, swaps: [{ year: 2027, round: 1, holder: 7, counterparty: 0 }] }, traded)
    })

    // The swap rule in a snake draft: the second round runs in reverse, so team 2, drafting third or fourth, picks
    // ahead of team 0 there. Team 0 then drafts team 2's 23-point second-rounder instead of its own 17.5, exactly
    // as if the two picks had been traded; team 0's second open spot makes the difference count.
    it('runs a swap in a reversed snake round by the reversed order', () => {
        const snake = league([[...squad(18, 44), ...squad(2, 10)], squad(20, 41.8), squad(20, 80), squad(20, 80)], 2, true)
        const swapped = { ...snake, swaps: [{ year: 2027, round: 2, holder: 0, counterparty: 2 }] }
        const exchanged = giveTo(giveTo(snake, 2027, 2, 0, 2), 2027, 2, 2, 0)
        sameOdds(swapped, exchanged)
        expect(Array.from(projectPickSlots(exchanged).odds)).not.toEqual(Array.from(projectPickSlots(snake).odds))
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
