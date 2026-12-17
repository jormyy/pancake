// The replay's snapshot on a day may use only what was known that day: a player's debut after it, or the team he
// debuts with, must not show in it (review of the projected pick slot backtest).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { loadWorld, runLeague } from './backtest.mjs'

// Real box score lines from the last week of 2020-21 and the first two weeks of 2021-22, as collect.mjs writes them.
const fixture = JSON.parse(gunzipSync(fs.readFileSync(new URL('../../../tests/fixtures/pick-slot-backtest/espn-box-scores-2021-2022.json.gz', import.meta.url))).toString('utf8'))
const LEAGUE = 2

// League 2's 2021-22 preseason snapshot, taken on the first Monday after opening night, replayed from these lines.
function preseason(lines2022) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pick-slot-backtest-'))
    try {
        fs.writeFileSync(path.join(dir, 'athletes.json'), JSON.stringify(fixture.athletes))
        fs.writeFileSync(path.join(dir, 'box_2021.jsonl'), fixture.box['2021'].map(line => JSON.stringify(line)).join('\n'))
        fs.writeFileSync(path.join(dir, 'box_2022.jsonl'), lines2022.map(line => JSON.stringify(line)).join('\n'))
        const world = loadWorld(dir, 2022)
        let taken = null
        runLeague(world, LEAGUE, (league, season, week, snapshot, rostered) => { if (week === 0) taken = { snapshot, rostered: new Set(rostered) } })
        const day = world.seasons[2022].weeks[0][0]
        const debutsLater = new Set([...world.seasons[2022].players.values()].filter(player => player.lines[0].date >= day).map(player => player.id))
        return { ...taken, debutsLater }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
}

const lines = fixture.box['2022']
const before = preseason(lines)
// Only a player on a roster that day puts his NBA team in the snapshot.
const someoneRostered = () => assert.ok([...before.debutsLater].some(id => before.rostered.has(id)), 'a player who debuts later is on a roster that day')

test('the team a player debuts with after the preseason day does not show in its snapshot', () => {
    someoneRostered()
    // Each later debut's lines move to the other team of the same game, which keeps every team's game days as they were.
    const teams = new Map()
    for (const line of lines) teams.set(line.g, [...new Set([...(teams.get(line.g) ?? []), line.t])])
    const moved = lines.map(line => before.debutsLater.has(line.a) ? { ...line, t: teams.get(line.g).find(team => team !== line.t) } : line)
    assert.deepEqual(preseason(moved).snapshot, before.snapshot)
})

test('whether a player debuts after the preseason day does not show in its snapshot', () => {
    someoneRostered()
    const neverDebut = lines.filter(line => !before.debutsLater.has(line.a))
    assert.deepEqual(preseason(neverDebut).snapshot, before.snapshot)
})
