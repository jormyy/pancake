import { boundary } from '../helpers/screen-view-boundary'
import { playerRow } from '../helpers/fixtures'
import { searchHarness, searchPayload } from '../helpers/search-view-fixture'
import { act } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

it('replaces local matches with the debounced server result', async () => {
    boundary.read.mockResolvedValueOnce(catalog()).mockResolvedValue({
        ...searchPayload(),
        players: [playerRow({ id: 'server', display_name: 'Nikola Jokic', nba_team: 'DEN', position: 'C' })],
    })
    await h.render()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => { h.latest.search.setQuery('trae') })
    expect(h.latest.results.players.map(row => row.id)).toEqual(['trae'])
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    await act(settled)
    expect(h.latest.results.players.map(row => row.id)).toEqual(['server'])
    await act(async () => { h.latest.search.setQuery('') })
    expect(h.latest.results.players.map(row => row.id)).toEqual(['server'])
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    await act(settled)
    expect(h.latest.results.players.map(row => row.id)).toEqual(['trae', 'jalen', 'luka'])
})
