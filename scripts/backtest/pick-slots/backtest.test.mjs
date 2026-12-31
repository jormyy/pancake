// The replay's snapshot on a day may use only what was known that day: a player's debut after it, the team he
// debuts with, the position he is listed at later, or a free agent the preseason could pick up before he has
// played must not show in it.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { maximumAssignment } from '../../season-sim/position-oracle.mjs'
import { gameDay, LIMITS, loadWorld, meetsLimit, runLeague, SLOTS } from './backtest.mjs'

// Real box score lines from the last week of 2020-21, the first two weeks of 2021-22 and the first five weeks of
// 2022-23, as collect.mjs writes them.
const fixture = JSON.parse(gunzipSync(fs.readFileSync(new URL('../../../tests/fixtures/pick-slot-backtest/espn-box-scores-2021-2023.json.gz', import.meta.url))).toString('utf8'))
const LEAGUE = 2

// League 2 replayed from these lines through the given season: the snapshot at its given week, who was rostered
// then and at the previous season's week 12, the snapshot's day, and who debuts on or after it.
function replay(season, week, box = fixture.box, athletes = fixture.athletes) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pick-slot-backtest-'))
    try {
        fs.writeFileSync(path.join(dir, 'athletes.json'), JSON.stringify(athletes))
        for (const year of Object.keys(box)) fs.writeFileSync(path.join(dir, `box_${year}.jsonl`), box[year].map(line => JSON.stringify(line)).join('\n'))
        const world = loadWorld(dir, season)
        const taken = new Map()
        runLeague(world, LEAGUE, (league, year, at, snapshot, rostered) => taken.set(`${year} ${at}`, { snapshot, rostered: new Set(rostered) }))
        const day = world.seasons[season].weeks[week][0]
        const debutsLater = new Set([...world.seasons[season].players.values()].filter(player => player.lines[0].date >= day).map(player => player.id))
        const seen = taken.get(`${season} ${week}`)
        if (!seen) throw new Error(`League ${LEAGUE} took no snapshot in ${season} week ${week}`)
        return { ...seen, rosteredBefore: taken.get(`${season - 1} 12`)?.rostered, day, debutsLater }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
}
const withSeason = (season, lines) => ({ ...fixture.box, [season]: lines })

const lines = fixture.box['2022']
const before = replay(2022, 0)
// Only a player on a roster that day puts his NBA team in the snapshot.
const someoneRostered = () => assert.ok([...before.debutsLater].some(id => before.rostered.has(id)), 'a player who debuts later is on a roster that day')

test('the team a player debuts with after the preseason day does not show in its snapshot', () => {
    someoneRostered()
    // Each later debut's lines move to the other team of the same game, which keeps every team's game days as they were.
    const teams = new Map()
    for (const line of lines) teams.set(line.g, [...new Set([...(teams.get(line.g) ?? []), line.t])])
    const moved = lines.map(line => before.debutsLater.has(line.a) ? { ...line, t: teams.get(line.g).find(team => team !== line.t) } : line)
    assert.deepEqual(replay(2022, 0, withSeason(2022, moved)).snapshot, before.snapshot)
})

test('whether a player debuts after the preseason day does not show in its snapshot', () => {
    someoneRostered()
    const neverDebut = lines.filter(line => !before.debutsLater.has(line.a))
    assert.deepEqual(replay(2022, 0, withSeason(2022, neverDebut)).snapshot, before.snapshot)
})

test('the position a player is listed at after a day does not show in that day\'s snapshot', () => {
    const fourth = replay(2023, 4)
    const later = fixture.box['2023'].filter(line => gameDay(line.d) >= fourth.day)
    // Earlier lineups count only if someone rostered that day played before it and is listed again after it.
    assert.ok(later.some(line => fourth.rostered.has(line.a) && !fourth.debutsLater.has(line.a)), 'a rostered player who already played is listed again later')
    const other = { PG: 'C', SG: 'PF', SF: 'PG', PF: 'SG', C: 'SF', G: 'F', F: 'G' }
    const relisted = fixture.box['2023'].map(line => gameDay(line.d) >= fourth.day ? { ...line, p: other[line.p] ?? 'C' } : line)
    assert.deepEqual(replay(2023, 4, withSeason(2023, relisted)).snapshot, fourth.snapshot)
})

test('a free agent who has not played by the preseason day is not picked up that day', () => {
    // A team whose players left the NBA refills from free agents in the preseason. Every player picked up after
    // last season's week 12 instead debuts after the day, so the refill would take one of them only by looking ahead.
    const opening = replay(2023, 0)
    const pickedUp = [...opening.rostered].filter(id => !opening.rosteredBefore.has(id) && fixture.athletes[id]?.draft?.year !== 2022)
    assert.ok(pickedUp.length > 0, 'a team picks up a free agent between last season\'s week 12 and the preseason day')
    const late = new Set(pickedUp)
    const returning = fixture.box['2023'].filter(line => !late.has(line.a) || gameDay(line.d) >= opening.day)
    const delayed = replay(2023, 0, withSeason(2023, returning))
    assert.notDeepEqual(delayed.rostered, opening.rostered, 'the preseason picks up someone else when those players have not played')
    const neverDebut = returning.filter(line => !delayed.debutsLater.has(line.a))
    assert.deepEqual(replay(2023, 0, withSeason(2023, neverDebut)).snapshot, delayed.snapshot)
})

for (const position of ['G', 'C', 'F', 'PG']) {
    test(`a ${position}-only league scores at most the legal one-day lineup`, () => {
        const players = Array.from({ length: 10 * 23 }, (_, i) => ({ a: String(i), t: 'A', p: position, min: 30, pts: 10 }))
        const box = {
            2021: players.map(row => ({ ...row, d: '2021-05-10T18:00Z', g: 'prior' })),
            2022: players.map(row => ({ ...row, d: '2021-10-25T18:00Z', g: 'opening' })),
        }
        const { snapshot } = replay(2022, 4, box, {})
        // Some managers skip a day. With identical active rosters, the best score must fill every legal slot.
        const roster = players.slice(0, 20).map(row => ({ player_id: row.a, position: row.p, points: row.pts }))
        const templates = [...new Set(SLOTS)].map(slot_type => ({ slot_type, slot_count: SLOTS.filter(slot => slot === slot_type).length }))
        assert.equal(Math.max(...snapshot.teams.map(team => team.pointsFor)), maximumAssignment(roster, templates).points)
    })
}

test('each accuracy row fails when one more pick lands outside one slot, or the misses add one more slot', () => {
    for (const limit of LIMITS) {
        assert.equal(meetsLimit(limit, { ...limit }), true, limit.label)
        assert.equal(meetsLimit(limit, { ...limit, withinOne: limit.withinOne - 1 }), false, limit.label)
        assert.equal(meetsLimit(limit, { ...limit, slotsMissed: limit.slotsMissed + 1 }), false, limit.label)
    }
})
