// @vitest-environment happy-dom
import { boundary } from '../helpers/screen-view-boundary'
import { playerRow } from '../helpers/fixtures'
import { searchHarness, searchPayload } from '../helpers/search-view-fixture'
import { act } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'


const h = searchHarness()

function catalog() {
    return {
        ...searchPayload(),
        players: [
            playerRow({ id: 'trae', display_name: 'Trae Young', nba_team: 'ATL', position: 'PG' }),
            playerRow({ id: 'jalen', display_name: 'Jalen Johnson', nba_team: 'ATL', position: 'SF' }),
            playerRow({ id: 'luka', display_name: 'Luka Doncic', nba_team: 'LAL', position: 'PG' }),
        ],
    }
}

const settled = () => new Promise<void>(resolve => setImmediate(resolve))

beforeEach(() => { boundary.read.mockResolvedValue(catalog()) })

it('filters the loaded players immediately while the debounce is pending', async () => {
    await h.render()
    expect(h.latest.results.players.map(row => row.id)).toEqual(['trae', 'jalen', 'luka'])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => { h.latest.search.setQuery('Trae') })
    expect(h.latest.results.players.map(row => row.id)).toEqual(['trae'])
    expect(h.latest.results.isSnapshot).toBe(true)
    expect(boundary.read).toHaveBeenCalledOnce()
})

it('matches every whitespace token against name, team, and position', async () => {
    await h.render()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => { h.latest.search.setQuery('  atl   pg ') })
    expect(h.latest.results.players.map(row => row.id)).toEqual(['trae'])
    await act(async () => { h.latest.search.setQuery('lal') })
    expect(h.latest.results.players.map(row => row.id)).toEqual(['luka'])
    await act(async () => { h.latest.search.setQuery('johnson sf') })
    expect(h.latest.results.players.map(row => row.id)).toEqual(['jalen'])
    await act(async () => { h.latest.search.setQuery('nobody') })
    expect(h.latest.results.players).toEqual([])
})

// Clearing needs the original page immediately, not a preview of the last server hit.
it('debounces typed searches but reuses the cached page directly on clear', async () => {
    const first = catalog()
    boundary.read.mockResolvedValueOnce(first).mockResolvedValue({
        ...searchPayload(),
        players: [playerRow({ id: 'jokic', display_name: 'Nikola Jokic', nba_team: 'DEN', position: 'C' }), first.players[1]],
    })
    await h.render()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => { h.latest.search.setQuery('jo') })
    expect(h.latest.results.players.map(row => row.id)).toEqual(['jalen'])
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    await act(settled)
    expect(h.latest.results.players.map(row => row.id)).toEqual(['jokic', 'jalen'])
    await act(async () => { h.latest.search.setQuery('') })
    expect(h.latest.results.preview).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    await act(settled)
    expect(h.latest.results.players.map(row => row.id)).toEqual(['trae', 'jalen', 'luka'])
    expect(boundary.read.mock.calls.map(([scope]) => scope.params.query)).toEqual(['', 'jo'])
})
