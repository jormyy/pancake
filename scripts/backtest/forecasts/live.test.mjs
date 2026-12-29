import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { atTime, snapshot, timeline } from './live-plays.mjs'

// Live odds replay: ESPN event 401809958, Indiana at Memphis, Oct 25, 2025.
// Keep the box and the timing, attribution and scoring fields of all 524 plays.
const fixture = new URL('../../../tests/fixtures/live-odds/mem-ind.json.gz', import.meta.url)
const { plays, rows } = JSON.parse(gunzipSync(readFileSync(fixture)).toString())
const log = timeline(plays, rows)
const id = rows[0].g

test('a live forecast sees the actual clock, shot and assist, not the following miss or rebound', () => {
    const frame = snapshot([{ id }], new Map([[id, log]]), Date.parse('2025-10-26T00:11:10Z'))
    assert.equal(frame.schedule[0].status, 'InProgress')
    assert.equal(frame.schedule[0].live_stats_elapsed_seconds, 25)
    // Sheppard's two-pointer adds 2 + 2 - 1; Mathurin's assist adds 2.
    assert.deepEqual(frame.scores, new Map([[`${id}:4433076`, 3], [`${id}:4683634`, 2]]))
})

test('a missed first-quarter heave does not cost Morant a player attempt in the live replay', () => {
    const before = atTime(log.events, Date.parse('2025-10-26T00:35:34Z'))
    const after = atTime(log.events, Date.parse('2025-10-26T00:35:56Z'))
    assert.equal(after.elapsed, 720)
    // Six points, two of three from the field, three boards and three assists.
    assert.deepEqual([before.scores.get('4279888'), after.scores.get('4279888')], [16, 16])
    assert.equal(log.disputed.size, 0)
})

test('a missing rebound flags only the affected live line until the final box can replace it', () => {
    const incomplete = timeline(plays.filter(p => p.wallclock !== '2025-10-26T00:11:31Z'), rows)
    const read = iso => snapshot([{ id }], new Map([[id, incomplete]]), Date.parse(iso))
    const live = read('2025-10-26T00:11:35Z')
    const mathurin = `${id}:4683634`
    assert.deepEqual(live.disputed, new Set([mathurin]))
    assert.equal(live.scores.get(mathurin), 2)
    const final = read('2025-10-26T02:27:21Z')
    assert.equal(final.schedule[0].status, 'Final')
    assert.equal(final.disputed.size, 0)
    assert.equal(final.scores.get(mathurin), 26 + 3 + 4 * 2 - 2 + 2 + 8 * 2 - 12 + 8 - 9)
})
