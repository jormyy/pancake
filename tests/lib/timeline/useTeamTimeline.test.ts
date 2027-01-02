// @vitest-environment happy-dom
import React from 'react'
import { act, render, renderHook, waitFor, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TimelineScreen from '@/components/timeline/TimelineScreen'
import { useTeamTimeline } from '@/lib/timeline/useTeamTimeline'
import type { TimelineEvent, TimelinePage } from '@/lib/timeline'

const mocks = vi.hoisted(() => ({ read: vi.fn(), generation: 0, params: {} as { memberId?: string } }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/timeline', async original => ({ ...await original<typeof import('@/lib/timeline')>(), getTeamTimeline: mocks.read }))
vi.mock('@/lib/navigation', () => ({ useLocalSearchParams: () => mocks.params }))
vi.mock('@/lib/league', () => ({ getLeagueMembers: async () => [{ id: 'a', team_name: 'Comets' }, { id: 'b', team_name: 'Suns' }] }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: { id: 'a' }, currentLeague: { id: 'league' }, membershipValidated: true, online: navigator.onLine,
}) }))
vi.mock('@/lib/session-cache-registry', async original => ({ ...await original<object>(), sessionGeneration: () => mocks.generation }))
const event = (id: string): TimelineEvent => ({ id, createdAt: '2026-10-27T10:00:00Z', kind: 'claim.failed',
    summary: 'Waiver claim failed', reason: 'Another team bid more.', memberId: 'a', entityId: id, detail: { bid_amount: 12 } })
const page = (ids: string[], more = false): TimelinePage => ({ events: ids.map(event), hasMore: more,
    nextCursor: more ? { createdAt: '2026-10-27T10:00:00Z', id: ids.at(-1)! } : null })
function deferred() {
    let resolve!: (value: TimelinePage) => void
    const promise = new Promise<TimelinePage>(done => { resolve = done })
    return { promise, resolve }
}
let latest!: ReturnType<typeof useTeamTimeline>
function Probe({ memberId = 'a', enabled = true }: { memberId?: string; enabled?: boolean }) {
    latest = useTeamTimeline({ leagueId: 'league', memberId, enabled })
    return null
}
beforeEach(() => { mocks.read.mockReset(); mocks.generation = 0; mocks.params = {} })

afterEach(() => { vi.unstubAllGlobals() })

it('shows offline recovery until a reconnected timeline read confirms an empty history', async () => {
    const reply = deferred()
    mocks.read.mockReturnValueOnce(reply.promise)
    vi.stubGlobal('navigator', { onLine: false })
    const beforeReply: string[] = []
    const view = render(React.createElement(React.Profiler, {
        id: 'timeline', onRender: () => { beforeReply.push(document.body.textContent ?? '') },
    }, React.createElement(TimelineScreen)))
    expect(mocks.read).not.toHaveBeenCalled()
    expect(view.baseElement.textContent).not.toContain('No activity here yet')
    expect(view.baseElement.textContent).toContain('Reconnect')
    vi.stubGlobal('navigator', { onLine: true })
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith('league', 'a')
    expect(view.getByLabelText('Loading timeline')).toBeTruthy()
    expect(beforeReply.join('\n')).not.toContain('No activity here yet')
    await act(async () => { reply.resolve(page([])) })
    expect(view.baseElement.textContent).toContain('No activity here yet')
    expect(view.baseElement.textContent).not.toContain('Reconnect')
})

// Another team's roster links here with its own member id, and every one of those timelines said "Your team activity".
it('names the other team whose activity is shown', async () => {
    mocks.params = { memberId: 'b' }
    mocks.read.mockResolvedValue(page(['3']))
    const labels: string[] = []
    const view = render(React.createElement(React.Profiler, {
        id: 'timeline', onRender: () => { labels.push(document.body.textContent ?? '') },
    }, React.createElement(TimelineScreen)))
    await view.findByText('Suns activity')
    expect(mocks.read).toHaveBeenCalledWith('league', 'b')
    expect(labels.join('\n')).not.toContain('Your team activity')
    view.unmount()
})

// The button sits below every loaded event. An error and Retry above the list were off screen for the person who pressed it.
it('reports a failed older page beside its button and retries there', async () => {
    mocks.read.mockResolvedValueOnce(page(['3'], true)).mockRejectedValueOnce({ message: 'TypeError: Failed to fetch' }).mockResolvedValueOnce(page(['2']))
    const view = render(React.createElement(TimelineScreen))
    const older = await view.findByRole('button', { name: 'Load older activity' })
    await act(async () => older.click())
    const alert = view.getByRole('alert')
    expect(alert.textContent).toBe('Could not load older activity.')
    expect(alert.parentElement).toBe(older.parentElement)
    const retry = view.getByRole('button', { name: 'Try again' })
    expect(retry).toBe(older)
    await act(async () => retry.click())
    expect(view.queryByRole('alert')).toBeNull()
    expect(view.getAllByText('Waiver claim failed')).toHaveLength(2)
    view.unmount()
})

describe('team timeline requests', () => {
    it('loads exact reasons and bids without rewriting them', async () => {
        mocks.read.mockResolvedValue(page(['3']))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        expect(latest.events[0].reason).toBe('Another team bid more.')
        expect(latest.events[0].detail.bid_amount).toBe(12)
        expect(mocks.read).toHaveBeenCalledWith('league', 'a')
        await act(async () => { renderer.unmount() })
    })
    it('keeps cursor order and removes duplicate entries when paging', async () => {
        mocks.read.mockResolvedValueOnce(page(['3', '2'], true)).mockResolvedValueOnce(page(['2', '1']))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        await act(async () => { await latest.loadMore() })
        expect(mocks.read).toHaveBeenLastCalledWith('league', 'a', { createdAt: '2026-10-27T10:00:00Z', id: '2' })
        expect(latest.events.map(item => item.id)).toEqual(['3', '2', '1'])
        expect(latest.hasMore).toBe(false)
        await act(async () => { renderer.unmount() })
    })
    it('drops an old team response after the team changes', async () => {
        const old = deferred()
        mocks.read.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page(['new']))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        await act(async () => { renderer.rerender(React.createElement(Probe, { memberId: 'b' })) })
        await act(async () => { old.resolve(page(['private-old'])) })
        expect(latest.events.map(item => item.id)).toEqual(['new'])
        await act(async () => { renderer.unmount() })
    })
    it('drops replies from the previous signed-in session', async () => {
        const old = deferred()
        mocks.read.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page(['new-user']))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        mocks.generation += 1
        await act(async () => { renderer.rerender(React.createElement(Probe)) })
        await act(async () => { old.resolve(page(['private-old'])) })
        expect(latest.events.map(item => item.id)).toEqual(['new-user'])
        await act(async () => { renderer.unmount() })
    })
    it('makes one paging request and preserves the cursor for retry', async () => {
        const next = deferred()
        mocks.read.mockResolvedValueOnce(page(['3'], true)).mockReturnValueOnce(next.promise).mockResolvedValueOnce(page(['2']))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        let loading!: Promise<void>
        await act(async () => { loading = latest.loadMore(); await latest.loadMore() })
        expect(mocks.read).toHaveBeenCalledTimes(2)
        await act(async () => { next.resolve(page(['2'])); await loading })
        expect(latest.events.map(item => item.id)).toEqual(['3', '2'])
        await act(async () => { renderer.unmount() })
    })
    it('shows a page error and retries without losing loaded entries', async () => {
        mocks.read.mockResolvedValueOnce(page(['3'], true)).mockRejectedValueOnce({ message: 'Connection lost' }).mockResolvedValueOnce(page(['2']))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        await act(async () => { await latest.loadMore() })
        expect(latest.error).toBe('Connection lost')
        expect(latest.events.map(item => item.id)).toEqual(['3'])
        await act(async () => { await latest.retry() })
        expect(latest.error).toBeNull()
        expect(latest.events.map(item => item.id)).toEqual(['3', '2'])
        await act(async () => { renderer.unmount() })
    })
    it('prevents a pending page from replacing a refreshed page', async () => {
        const old = deferred()
        mocks.read.mockResolvedValueOnce(page(['3'], true)).mockReturnValueOnce(old.promise).mockResolvedValueOnce(page(['5']))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        let loading!: Promise<void>
        await act(async () => { loading = latest.loadMore() })
        await act(async () => { await latest.refresh() })
        await act(async () => { old.resolve(page(['2'])); await loading })
        expect(latest.events.map(item => item.id)).toEqual(['5'])
        await act(async () => { renderer.unmount() })
    })
    it('retries a failed refresh even when older pages remain', async () => {
        mocks.read.mockResolvedValueOnce(page(['3'], true)).mockRejectedValueOnce({ message: 'Refresh failed' }).mockResolvedValueOnce(page(['4'], true))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        await act(async () => { await latest.refresh() })
        expect(latest.error).toBe('Refresh failed')
        await act(async () => { await latest.retry() })
        expect(mocks.read).toHaveBeenLastCalledWith('league', 'a')
        expect(latest.events.map(item => item.id)).toEqual(['4'])
        await act(async () => { renderer.unmount() })
    })
    it('clears private rows when disabled and does not request data', async () => {
        mocks.read.mockResolvedValue(page(['3']))
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(Probe)) })
        await act(async () => { renderer.rerender(React.createElement(Probe, { enabled: false })) })
        expect(latest.events).toEqual([])
        expect(mocks.read).toHaveBeenCalledTimes(1)
        await act(async () => { renderer.unmount() })
    })
})

// Connectivity can suspend a timeline read, but an access change must still retire every private row.
it('keeps authorized rows offline and blocks paging until reconnect validates the first page', async () => {
    const next = deferred()
    mocks.read.mockResolvedValueOnce(page(['today'], true)).mockRejectedValueOnce(new Error('Could not verify access')).mockReturnValueOnce(next.promise).mockResolvedValueOnce(page(['earlier']))
    vi.stubGlobal('navigator', { onLine: true })
    const view = render(React.createElement(TimelineScreen))
    const row = await view.findByText('Waiver claim failed')
    const link = view.getByRole('button', { name: 'Load older activity' }) as HTMLButtonElement
    vi.stubGlobal('navigator', { onLine: false })
    await act(async () => { window.dispatchEvent(new Event('offline')) })
    expect(row.isConnected).toBe(true)
    expect(link.disabled).toBe(true)
    expect(view.baseElement.textContent).toMatch(/offline/i)
    expect(mocks.read).toHaveBeenCalledOnce()
    vi.stubGlobal('navigator', { onLine: true })
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(link.disabled).toBe(true)
    expect(row.isConnected).toBe(true)
    expect(mocks.read).toHaveBeenLastCalledWith('league', 'a')
    await act(async () => view.getByRole('button', { name: 'Try again' }).click())
    expect(link.disabled).toBe(true)
    await act(async () => next.resolve(page(['today'], true)))
    expect(link.disabled).toBe(false)
    await act(async () => link.click())
    expect(view.getAllByText('Waiver claim failed')).toHaveLength(2)
    expect(row.isConnected).toBe(true)
    view.unmount()
})

it.each(['membership', 'sign-out', 'account', 'league'])('clears the offline timeline immediately on %s change', async cause => {
    mocks.read.mockResolvedValueOnce(page(['today'], true)).mockResolvedValue(page(['should-not-load']))
    const view = renderHook(({ enabled, online, leagueId, memberId }) => useTeamTimeline({ enabled, online, leagueId, memberId }), {
        initialProps: { leagueId: 'league', memberId: 'a' as string | null, enabled: true, online: true },
    })
    await waitFor(() => expect(view.result.current.events).toHaveLength(1))
    const offline = { leagueId: 'league', memberId: 'a', enabled: true, online: false }
    view.rerender(offline)
    await act(async () => { await view.result.current.loadMore(); await view.result.current.refresh() })
    expect(view.result.current.events).toHaveLength(1)
    if (cause === 'account') mocks.generation++
    view.rerender({ ...offline, enabled: cause !== 'membership', memberId: cause === 'sign-out' ? null : 'a', leagueId: cause === 'league' ? 'other' : 'league' })
    expect(view.result.current.events).toEqual([])
    expect(mocks.read).toHaveBeenCalledOnce()
    view.unmount()
})

// Reconnect used to drop every page below the first, taking the reader back to the top of the timeline.
it('keeps older events until a refreshed window has been read through the new cursor', async () => {
    const older = deferred()
    mocks.read.mockResolvedValueOnce(page(['3', '2'], true)).mockResolvedValueOnce(page(['1']))
        .mockResolvedValueOnce(page(['4', '3'], true)).mockReturnValueOnce(older.promise)
    const view = renderHook((online: boolean) => useTeamTimeline({ leagueId: 'league', memberId: 'a', online }), { initialProps: true })
    const ids = () => view.result.current.events.map(item => item.id)
    try {
        await waitFor(() => expect(ids()).toEqual(['3', '2']))
        await act(async () => { await view.result.current.loadMore() })
        view.rerender(false)
        expect(ids()).toEqual(['3', '2', '1'])
        await act(async () => view.rerender(true))
        expect(ids()).toEqual(['3', '2', '1'])
        expect(view.result.current.canPage).toBe(false)
        expect(mocks.read).toHaveBeenLastCalledWith('league', 'a', { createdAt: '2026-10-27T10:00:00Z', id: '3' })
        await act(async () => older.resolve(page(['2', '1'])))
        expect(ids()).toEqual(['4', '3', '2', '1'])
        expect(view.result.current.hasMore).toBe(false)
    } finally { view.unmount() }
})
