// @vitest-environment happy-dom
// A press starts a page's read. When the answer is back before the page opens, the page takes it as its own answer once;
// after that, or when something changed meanwhile, the page checks its data as it always does.
import { boundary, bumpView, held } from '../helpers/screen-view-boundary'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useScreenView } from '@/hooks/use-screen-view'
import { readOnPress } from '@/lib/cache/press-reads'
import { readScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'

const profile = { accountId: 'account', screen: 'profile' } as const
const offers = screenScope('trades', 'league', 'member', { tab: 'offers', limit: 10, offerDecisions: true }, 'account')
const roster = screenScope('roster', 'league', 'member', {}, 'account')
const settle = (ms = 0) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
const open = (scope: Parameters<typeof readOnPress>[0]) => renderHook(() => useScreenView<{ name: string }>(scope)).result
const answer = (name: string) => boundary.read.mockResolvedValue({ name })

afterEach(cleanup)

it.each([['Profile', profile], ['Offers', offers], ['Roster', roster]])('opens %s on the answer its press already has, without asking twice', async (_, scope) => {
    answer('pressed')
    readOnPress(scope)
    await settle()
    const page = open(scope)
    expect(page.current).toMatchObject({ data: { name: 'pressed' }, loading: false, refreshing: false })
    await settle(250)
    expect(boundary.read).toHaveBeenCalledTimes(1)
    expect(boundary.checks).not.toHaveBeenCalled()
})

it('still runs a caller\'s own check at once on the answer its press already has', async () => {
    answer('pressed')
    readOnPress(roster)
    await settle()
    const check = held<void>()
    const own = vi.fn(async (...args: Parameters<typeof readScreenView>) => {
        const view = await readScreenView(...args)
        await check.promise
        return view
    }) as typeof readScreenView
    const page = renderHook(() => useScreenView<{ name: string }>(roster, true, { read: own })).result
    await settle()
    expect(page.current).toMatchObject({ data: { name: 'pressed' }, refreshing: true })
    await act(async () => check.resolve())
    expect(page.current.refreshing).toBe(false)
    await settle(250)
    expect(own).toHaveBeenCalledTimes(1)
    expect(boundary.read).toHaveBeenCalledTimes(1)
})

it('checks an answer again when the press did not lead straight to the page', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    answer('pressed')
    readOnPress(profile)
    await act(() => vi.advanceTimersByTimeAsync(2_000))
    answer('now')
    const page = open(profile)
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(page.current.data).toEqual({ name: 'now' })
})

it('reads again when the league changed between the answer and the page', async () => {
    answer('pressed')
    readOnPress(roster)
    await settle()
    await act(async () => { await bumpView('league', 'roster') })
    answer('now')
    const page = open(roster)
    await settle(250)
    expect(page.current.data).toEqual({ name: 'now' })
})

it('lets the page read for itself when the press got no answer', async () => {
    boundary.read.mockRejectedValueOnce(new Error('The connection dropped.'))
    readOnPress(roster)
    await settle()
    answer('now')
    const page = open(roster)
    await settle()
    expect(page.current).toMatchObject({ data: { name: 'now' }, error: null })
})
