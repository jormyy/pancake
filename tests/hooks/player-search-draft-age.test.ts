import { act } from 'react-test-renderer'
import { expect, it } from 'vitest'
import { boundary } from '../helpers/screen-view-boundary'
import { searchHarness, searchPayload } from '../helpers/search-view-fixture'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const search = searchHarness()

it('waivers Draft Age: keeps the cutoff and youngest-first order across pages without changing the saved sort', async () => {
    const payload = searchPayload(['lebron-james', 'cooper-flagg'], true)
    payload.players[0].dynasty_rank = 100
    payload.players[1].dynasty_rank = 1
    boundary.read.mockResolvedValue(payload)
    await search.render()
    await act(async () => {
        search.latest.availabilityFilter.setValue('waivers')
        search.latest.sort.setMode('dynasty')
    })
    const params = () => boundary.read.mock.calls.at(-1)?.[0].params
    expect(params()).not.toHaveProperty('draftAgeBefore')
    await act(async () => { search.latest.toggles.setDraftAgeBefore(19) })
    expect(search.latest.activeFilterCount).toBe(2)
    expect(params()).toMatchObject({ availability: 'waivers', draftAgeBefore: 19, sortBy: 'draft_age', sortDir: 'asc' })
    expect(search.latest.results.players.map(player => player.id)).toEqual(['lebron-james', 'cooper-flagg'])
    await act(async () => { await search.latest.results.loadMore() })
    expect(params()).toMatchObject({ draftAgeBefore: 19, offset: 2 })
    await act(async () => { search.latest.toggles.setDraftAgeBefore(20) })
    expect(params()).toMatchObject({ draftAgeBefore: 20 })
    expect(params()).not.toHaveProperty('offset')
    await act(async () => { search.latest.toggles.setDraftAgeBefore(null) })
    expect(search.latest.sort.mode).toBe('dynasty')
    expect(search.latest.results.players.map(player => player.id)).toEqual(['cooper-flagg', 'lebron-james'])
    await act(async () => { search.latest.toggles.setDraftAgeBefore(19) })
    await act(async () => { search.latest.clearAllFilters() })
    expect(search.latest.toggles.draftAgeBefore).toBeNull()
    expect(search.latest.activeFilterCount).toBe(0)
    expect(search.latest.sort.mode).toBe('fpts')
})
