// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { textHosts } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TeamTimelineScreen } from '@/components/timeline/TeamTimelineScreen'
import { timelineMatches, timelineRelativeTime, type TimelineEvent } from '@/lib/timeline'

vi.mock('@/components/ui/ScreenFrame', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ScreenFrame: mockHost('ScreenFrame') }) })
vi.mock('@/components/ui/SegmentedControl', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ SegmentedControl: mockHost('SegmentedControl') }) })
vi.mock('@/components/ui/Button', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
const mocks = vi.hoisted(() => ({ state: { events: [] as TimelineEvent[], loading: false, loadingMore: false, hasMore: false,
    error: null as string | null, refresh: vi.fn(), loadMore: vi.fn(), retry: vi.fn() } }))
vi.mock('@/lib/timeline/useTeamTimeline', () => ({ useTeamTimeline: () => mocks.state }))
const makeEvent = (id: string, kind: string, summary: string, reason: string | null): TimelineEvent => ({
    id, createdAt: new Date().toISOString(), kind, summary, reason, memberId: 'a', entityId: id, detail: {},
})
function content(renderer: RenderResult) { return textHosts(renderer.baseElement).map(node => node.textContent).flat().join(' ') }
beforeEach(() => {
    mocks.state.events = [makeEvent('1', 'claim.failed', 'Waiver claim failed', 'Bid tied; the other team has priority.'),
        makeEvent('2', 'trade.executed', 'Trade executed', 'Review window completed.'),
        makeEvent('3', 'lineup.auto_set', 'Lineup auto-set', null), makeEvent('4', 'scores.finalized', 'Matchup scores finalized', null)]
    mocks.state.error = null
    mocks.state.hasMore = false
    vi.clearAllMocks()
})
describe('timeline screen', () => {
    it('renders recorded reasons for claims and trades plus lineup and score outcomes', async () => {
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(TeamTimelineScreen, { leagueId: 'league', memberId: 'a' })) })
        for (const entry of mocks.state.events) {
            expect(content(renderer)).toContain(entry.summary)
            if (entry.reason) expect(content(renderer)).toContain(entry.reason)
        }
        expect(content(renderer)).toContain('Just now')
        await act(async () => { renderer.unmount() })
    })
    it('filters entries and retains the recorded reason text', async () => {
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(TeamTimelineScreen, { leagueId: 'league', memberId: 'a' })) })
        const filter = findMock(renderer.baseElement, 'SegmentedControl')
        expect(filter.props.options.map((option: { label: string }) => option.label)).toEqual(['All', 'Claims', 'Trades', 'Lineups', 'Scores'])
        await act(async () => { filter.props.onChange('claims') })
        expect(content(renderer)).toContain('Bid tied; the other team has priority.')
        expect(content(renderer)).not.toContain('Trade executed')
        await act(async () => { renderer.unmount() })
    })
    it('retains paging access when the first page has no matching category', async () => {
        mocks.state.hasMore = true
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(TeamTimelineScreen, { leagueId: 'league', memberId: 'a', entityId: 'older' })) })
        expect(content(renderer)).toContain('No matching activity on this page.')
        const button = findAllMocks(renderer.baseElement, 'Button').find(node => node.props.title === 'Load older activity')!
        await act(async () => { button.props.onClick() })
        expect(mocks.state.loadMore).toHaveBeenCalledOnce()
        await act(async () => { renderer.unmount() })
    })
    it('keeps an offer and its counteroffer in one trade history', async () => {
        mocks.state.events = [
            { ...makeEvent('new', 'trade.executed', 'Trade executed', null), threadId: 'old' },
            { ...makeEvent('old', 'trade.sent', 'Trade offer sent', null), threadId: 'old' },
            { ...makeEvent('other', 'trade.executed', 'Unrelated trade', null), threadId: 'other' },
        ]
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(TeamTimelineScreen, { leagueId: 'league', memberId: 'a', entityId: 'new', filter: 'trades' })) })
        expect(content(renderer)).toContain('Trade executed')
        expect(content(renderer)).toContain('Trade offer sent')
        expect(content(renderer)).not.toContain('Unrelated trade')
        await act(async () => { renderer.unmount() })
    })
    it('matches all requested categories and keeps picks and settings under All', () => {
        expect(mocks.state.events.map(event => timelineMatches(event, 'trades'))).toEqual([false, true, false, false])
        expect(timelineMatches(makeEvent('5', 'pick.made', '', null), 'all')).toBe(true)
        expect(timelineMatches(makeEvent('6', 'settings.changed', '', null), 'all')).toBe(true)
    })
    it('shows relative times across minute, hour and day boundaries', () => {
        const now = Date.parse('2026-10-27T12:00:00Z')
        expect(timelineRelativeTime('2026-10-27T11:58:00Z', now)).toBe('2m ago')
        expect(timelineRelativeTime('2026-10-27T10:00:00Z', now)).toBe('2h ago')
        expect(timelineRelativeTime('2026-10-25T12:00:00Z', now)).toBe('2d ago')
        expect(timelineRelativeTime('2026-10-27T13:00:00Z', now)).toBe('Just now')
    })
})
