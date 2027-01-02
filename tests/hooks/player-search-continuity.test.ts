// @vitest-environment happy-dom
import { act } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { searchHarness, searchPayload } from '../helpers/search-view-fixture'
import { cachedScreenView, clearScreenViews, saveScreenView } from '@/lib/cache/screen-cache'

const h = searchHarness()
const ids = () => h.latest.results.players.map(row => row.id)
const watches = (includePlayerIds: string[]) => h.render({ includePlayerIds })
const page = (start: number, count = 20, more = true) => searchPayload(Array.from({ length: count }, (_, i) => String(i + start)), more)

it.each([
    { before: ['a', 'b', 'c'], after: ['a', 'c'], shared: ['a', 'c'] },
    { before: ['a'], after: ['a', 'b'], shared: ['a'] },
    { before: ['a', 'b'], after: ['a', 'c'], shared: ['a'] },
])('keeps just the shared rows of $before while reading $after, including retry', async ({ before, after, shared }) => {
    const next = held<ReturnType<typeof searchPayload>>()
    boundary.read.mockResolvedValueOnce(searchPayload(before)).mockReturnValueOnce(next.promise).mockResolvedValueOnce(searchPayload(after))
    await watches(before)
    h.frames.length = 0
    await watches(after)
    expect(ids()).toEqual(shared)
    expect(h.latest.results.isSnapshot).toBe(true)
    expect(h.latest.results.nextPageKey).toBeNull()
    await act(async () => next.reject(new Error('Could not refresh')))
    expect(h.latest.results.error?.message).toBe('Could not refresh')
    expect(ids()).toEqual(shared)
    await act(async () => h.latest.results.retry())
    expect(ids()).toEqual(after)
    expect(h.latest.results.isSnapshot).toBe(false)
    expect(h.frames.every(frame => shared.every(id => frame.results.players.some(row => row.id === id)))).toBe(true)
})

it('keeps the loaded Saved window until the new tail arrives and never caches a projected page', async () => {
    const all = page(0, 42).players.map(p => p.id)
    const survivors = all.filter(id => id !== '6')
    const tail = held<ReturnType<typeof searchPayload>>()
    boundary.read.mockImplementation(async ({ params }) => {
        const offset = Number(params.offset ?? 0)
        const list = params.includePlayerIds as string[]
        if (list.length === survivors.length && offset === 20) return tail.promise
        return searchPayload(list.slice(offset, offset + 20), offset + 20 < list.length)
    })
    await watches(all)
    await act(async () => { await h.latest.results.loadMore() })
    await act(async () => { await h.latest.results.loadMore() })
    h.frames.length = 0
    await watches(survivors)
    expect(ids()).toEqual(survivors)
    expect(h.latest.results.isSnapshot).toBe(true)
    const request = boundary.read.mock.calls[3][0]
    const entry = cachedScreenView<ReturnType<typeof searchPayload>>({ ...request, screen: 'players', accountId: 'account' })
    expect(entry?.value.players.length ?? 0).toBeLessThanOrEqual(20)
    await act(async () => tail.resolve(searchPayload(survivors.slice(20, 40), true)))
    expect(ids()).toEqual(survivors)
    expect(h.frames.every(frame => frame.results.players.length === 41)).toBe(true)
    expect(h.latest.results.isSnapshot).toBe(false)
    expect(h.latest.results.nextPageKey).toBeNull()
})

it('preserves a two-page match through debounce and a superseded search without certifying an intermediate reply', async () => {
    const late = held<ReturnType<typeof searchPayload>>()
    boundary.read.mockImplementation(async ({ params }) => params.query === 'Pla' ? late.promise : page(Number(params.offset ?? 0)))
    await h.render()
    await act(async () => { await h.latest.results.loadMore() })
    const previous = ids()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    h.frames.length = 0
    await act(async () => h.latest.search.setQuery('Pla'))
    await act(async () => vi.advanceTimersByTimeAsync(250))
    expect(ids()).toEqual(previous)
    expect(h.latest.results.nextPageKey).toBeNull()
    await act(async () => h.latest.search.setQuery('Player'))
    await act(async () => late.resolve(searchPayload(['wrong'])))
    expect(ids()).toEqual(previous)
    await act(async () => vi.advanceTimersByTimeAsync(250))
    await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)) })
    expect(h.frames.every(frame => frame.results.players.length === 40)).toBe(true)
    expect(h.latest.results.isSnapshot).toBe(false)
})

it('projects only eligible rows under combined filters while the server is pending and honors an empty answer', async () => {
    const list = searchPayload(['one', 'two', 'three', 'four', 'five', 'six'])
    list.players[1].eligible_positions = ['C']
    list.players[2].nba_team = 'BOS'
    list.players[3].injury_status = 'Out'
    list.players[4].years_exp = 1
    list.players[0].years_exp = 0
    list.players[5].years_exp = 0
    list.ownedMap = { six: { memberId: 'other', teamName: 'Other' } }
    const next = held<typeof list>()
    boundary.read.mockResolvedValueOnce(list).mockReturnValueOnce(next.promise)
    await h.render()
    await act(async () => {
        h.latest.position.setValue('G')
        h.latest.teamPicker.setSelectedTeams(['LAL'])
        h.latest.health.setValue('healthy')
        h.latest.toggles.setRookiesOnly(true)
    })
    expect(ids()).toEqual(['one'])
    expect(h.latest.results.isSnapshot).toBe(true)
    await act(async () => next.resolve(searchPayload([])))
    expect(ids()).toEqual([])
    expect(h.latest.results.isSnapshot).toBe(false)
})

it('never lends rows across identity or generation changes, even on offline cache misses', async () => {
    boundary.read.mockResolvedValue(searchPayload(['private']))
    await h.render()
    boundary.online = false
    await h.render()
    expect(ids()).toEqual(['private'])
    expect(h.latest.results.isSnapshot).toBe(true)
    clearScreenViews()
    boundary.generation++
    await h.render()
    expect(ids()).toEqual([])
    await h.render({ member: 'other' })
    expect(ids()).toEqual([])
})

it('does not append a stale page to a superseding shorter result', async () => {
    const old = held<ReturnType<typeof searchPayload>>()
    boundary.read.mockResolvedValueOnce(page(0)).mockReturnValueOnce(old.promise)
    await h.render()
    let pending!: Promise<void>
    await act(async () => { pending = h.latest.results.loadMore() })
    const request = boundary.read.mock.calls[0][0]
    await act(async () => saveScreenView({ ...request, screen: 'players', accountId: 'account' }, searchPayload(['only']), '2', true))
    await act(async () => { old.resolve(page(20)); await pending })
    expect(ids()).toEqual(['only'])
    expect(h.latest.results.nextPageKey).toBeNull()
})

it('does not label season figures as window figures or assume unknown draft ages', async () => {
    const next = held<ReturnType<typeof searchPayload>>()
    const draft = held<ReturnType<typeof searchPayload>>()
    boundary.read.mockResolvedValueOnce(searchPayload(['season'])).mockReturnValueOnce(next.promise).mockReturnValueOnce(draft.promise)
    await h.render()
    await act(async () => h.latest.statsWindow.setDays(7))
    expect(ids()).toEqual([])
    expect(h.latest.results.previousRows?.map(player => player.id)).toEqual(['season'])
    await act(async () => next.resolve(searchPayload(['week'])))
    expect(ids()).toEqual(['week'])
    await act(async () => h.latest.toggles.setDraftAgeBefore(19))
    expect(ids()).toEqual([])
    expect(h.latest.results.previousRows?.map(player => player.id)).toEqual(['week'])
    await act(async () => draft.resolve(searchPayload([])))
    expect(ids()).toEqual([])
    expect(h.latest.results.previousRows).toBeUndefined()
})

it('rebuilds an evicted window on return without shrinking the mounted results', async () => {
    boundary.read.mockImplementation(async ({ params }) => page(Number(params.offset ?? 0)))
    await h.render()
    await act(async () => { await h.latest.results.loadMore() })
    const original = ids()
    boundary.focused = false
    await h.render()
    clearScreenViews()
    h.frames.length = 0
    boundary.focused = true
    await h.render()
    expect(ids()).toEqual(original)
    expect(h.frames.every(frame => frame.results.players.length === original.length)).toBe(true)
})
