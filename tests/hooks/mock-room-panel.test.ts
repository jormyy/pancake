// @vitest-environment happy-dom
import '@/tests/helpers/native-component-mocks'
import React from 'react'
import { act, render, renderHook, fireEvent, type RenderResult } from '@testing-library/react'
import { findByLabel, labelOf, press, pressables, textHosts, buttonsNamed } from '@/tests/helpers/dom-tree'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MockRoomsPanel } from '@/components/league/MockRoomsPanel'
import { displayedMockRoomStatus, useMockRoomsController } from '@/hooks/use-mock-rooms-controller'
import { apiPost } from '@/lib/shared/api'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'
import type { MockDraftRoom } from '@/lib/mockDraftRooms'
vi.mock('@/lib/alert', () => ({ showAlert: vi.fn() }))
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))

vi.mock('@/components/ui/ScreenStatusOverlay', () => ({ ScreenStatusScrollView: 'div' }))
vi.mock('@/hooks/use-web-viewport', () => ({ useWebViewport: () => ({ viewportHeight: 900 }) }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button'), usePageMetrics: () => ({ padX: 16 }) }) })
const noop = () => {}
const room = (id: string, offset: number): MockDraftRoom => ({
    id, leagueId: 'league', draftType: 'auction', status: 'pending', roomStatus: 'scheduled',
    roomName: id, scheduledAt: new Date(Date.now() + offset).toISOString(), startedAt: null,
    completedAt: null, createdByMemberId: 'creator', creatorTeamName: 'Creator Team', pickTimerSeconds: 30,
    rounds: null, nominationOrderMode: 'user_nominated', timerExpiryBehavior: 'auction_no_bid',
    participants: Array.from({ length: 10 }, (_, index) => ({ memberId: `member-${index}`, teamName: `Team ${index}`, joinedAt: '' })),
    isJoined: true, isCreator: true,
})
const props = (rooms: MockDraftRoom[]) => ({
    rooms, roomName: '', onRoomNameChange: noop, roomDraftType: 'auction' as const, onRoomDraftTypeChange: noop,
    roomScheduledAt: '', onRoomScheduledAtChange: noop, roomSubmitting: false, draftLoading: false, sendingRooms: null,
    nominationMode: 'user_nominated' as const, onNominationModeChange: noop, draftTimerSeconds: 30,
    onDraftTimerSecondsChange: noop, rookieRounds: 3 as const, onRookieRoundsChange: noop,
    rookieTimerExpiryBehavior: 'auto_pick' as const, onRookieTimerExpiryBehaviorChange: noop,
    onCreateRoom: async () => undefined, onOpenRoom: noop, onJoinRoom: noop, onLeaveRoom: noop, onStartRoom: noop, onDeleteRoom: noop,
})
let renderer: RenderResult | undefined
const starts = () => pressables(renderer!.baseElement).map(labelOf).filter(label => /^Start /.test(String(label ?? '')))
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-24T12:00:00Z')) })
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers() })

it('shows Start when each scheduled room reaches its time without another fetch', async () => {
    await act(async () => { renderer = render(React.createElement(MockRoomsPanel, props([room('First', 1000), room('Second', 2000)]))) })
    expect(starts()).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(starts()).toEqual(['Start First'])
    expect(vi.getTimerCount()).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(starts()).toEqual(['Start First', 'Start Second'])
    expect(vi.getTimerCount()).toBe(0)
})

function practiceLobby() {
    const open = vi.fn()
    const post = vi.mocked(apiPost).mockReset()
    const Lobby = ({ row }: { row: MockDraftRoom }) => {
        const controller = useMockRoomsController({
            leagueId: row.leagueId, memberId: 'creator', openDraftRoom: open, refreshRooms: vi.fn(),
        })
        return React.createElement(MockRoomsPanel, {
            ...props([row]), sendingRooms: controller.sendingRooms,
            onStartRoom: controller.handleStartMockRoom, onOpenRoom: open,
        })
    }
    const lobby = (row: MockDraftRoom, key = 'back') => React.createElement(Lobby, { row, key })
    const click = (label: string) => act(async () => press(findByLabel(renderer!.baseElement, label)))
    return { open, post, lobby, click }
}

it.each(['tab', 'league', 'account', 'cache clear'])('scopes a start still in flight across %s changes', async change => {
    const pending = room('Practice', -1000)
    const { open, post, lobby, click } = practiceLobby()
    const start = Promise.withResolvers<unknown>()
    post.mockReturnValueOnce(start.promise)
    setSessionOwner('original')
    try {
        renderer = render(lobby(pending))
        await click('Start Practice')
        if (change === 'tab') renderer.rerender(React.createElement('div'))
        if (change === 'league') renderer.rerender(lobby({ ...pending, leagueId: 'other' }))
        if (change === 'account') setSessionOwner('replacement')
        if (change === 'cache clear') clearSessionCaches()
        await act(async () => start.resolve({ draft: { id: pending.id, status: 'in_progress' } }))
        expect(open).not.toHaveBeenCalled()
        if (change === 'league') expect(starts()).toEqual(['Start Practice'])
        renderer.rerender(lobby(pending))
        if (change === 'account' || change === 'cache clear') {
            expect(starts()).toEqual(['Start Practice'])
        } else {
            expect(starts()).toEqual([])
            await click('Enter Practice')
            expect(open).toHaveBeenCalledWith(pending.id, pending.draftType)
            clearSessionCaches()
            renderer.rerender(lobby(pending))
            expect(starts()).toEqual(['Start Practice'])
        }
        expect(post).toHaveBeenCalledTimes(1)
    } finally { setSessionOwner(null) }
})

it.each(['auction', 'snake'] as const)('keeps a confirmed %s start on Back despite a late pending list', async draftType => {
    const pending = { ...room('Practice', -1000), draftType }
    const { open, post, lobby, click } = practiceLobby()
    post.mockRejectedValueOnce(new Error('Seat lost'))
        .mockResolvedValueOnce({ draft: { id: pending.id, status: 'in_progress' } })
    try {
        renderer = render(lobby(pending, 'initial'))
        await click('Start Practice')
        expect(open).not.toHaveBeenCalled()
        await click('Start Practice')
        expect(open).toHaveBeenCalledWith(pending.id, draftType)

        renderer.rerender(lobby(pending))
        expect(starts()).toEqual([])
        expect(renderer.queryByLabelText('Delete Practice')).toBeNull()
        await click('Enter Practice')
        expect(open).toHaveBeenCalledTimes(2)
        expect(post).toHaveBeenCalledTimes(2)
        renderer.rerender(lobby({ ...pending, status: 'paused' }))
        expect(renderer.getByLabelText('Enter Practice')).toBeTruthy()
        renderer.rerender(lobby({ ...pending, leagueId: 'other' }))
        expect(starts()).toEqual(['Start Practice'])
        renderer.rerender(lobby({ ...pending }))
        expect(renderer.getByLabelText('Enter Practice')).toBeTruthy()
        renderer.rerender(lobby({ ...pending, status: draftType === 'auction' ? 'completed' : 'cancelled' }))
        expect(renderer.getByLabelText('View Practice')).toBeTruthy()
        renderer.rerender(lobby(pending))
        expect(starts()).toEqual(['Start Practice'])
    } finally { clearSessionCaches() }
})

it('forgets a confirmed start on successful deletion, not a refused delete', async () => {
    const pending = room('Practice', -1000)
    const finished = { ...pending, status: 'completed' }
    vi.mocked(apiPost).mockReset().mockResolvedValueOnce({ draft: { id: pending.id, status: 'in_progress' } })
        .mockRejectedValueOnce(new Error('Still live')).mockResolvedValueOnce({})
    const hook = renderHook(() => useMockRoomsController({
        leagueId: pending.leagueId, memberId: 'creator', openDraftRoom: vi.fn(), refreshRooms: vi.fn(),
    }))
    try {
        await act(async () => hook.result.current.handleStartMockRoom(pending))
        await act(async () => hook.result.current.handleDeleteMockRoom(finished))
        expect(displayedMockRoomStatus(pending, Date.now())).toBe('live')
        await act(async () => hook.result.current.handleDeleteMockRoom(finished))
        expect(displayedMockRoomStatus(pending, Date.now())).toBe('active')
    } finally { hook.unmount(); clearSessionCaches() }
})

it('shows the creator and joined count without listing every team', async () => {
    await act(async () => { renderer = render(React.createElement(MockRoomsPanel, props([room('Mock', -1000)]))) })
    const text = textHosts(renderer!.baseElement)
        .map(node => node.textContent ?? '').find(value => value.startsWith('Creator:'))
    expect(text).toBe('Creator: Creator Team · 10 joined')
    const card = [...renderer!.baseElement.querySelectorAll<HTMLElement>('[role="listitem"]')][0]
    expect(labelOf(card)).toContain('10 joined')
    expect(labelOf(card)).not.toContain('Team 0')
})

it('clears the scheduled start timeout when the panel closes', async () => {
    await act(async () => { renderer = render(React.createElement(MockRoomsPanel, props([room('Later', 1000)]))) })
    expect(vi.getTimerCount()).toBe(1)
    await act(async () => renderer!.unmount())
    renderer = undefined
    expect(vi.getTimerCount()).toBe(0)
})

it('catches a start time that passes between rendering and scheduling the timeout', async () => {
    const rooms = [room('Due', 1000)]
    const Probe = () => {
        React.useLayoutEffect(() => { vi.setSystemTime(Date.now() + 1000) }, [])
        return React.createElement(MockRoomsPanel, props(rooms))
    }
    await act(async () => { renderer = render(React.createElement(Probe)) })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(starts()).toEqual(['Start Due'])
    expect(vi.getTimerCount()).toBe(0)
})


it('retains failed creation input and releases the completed composer', async () => {
    vi.stubGlobal('window', new EventTarget())
    const { isPwaUpdateHeld } = await import('@/lib/pwa-update-guard')
    const onCreateRoom = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(true)
    const initial = { ...props([]), onCreateRoom }
    try {
        await act(async () => { renderer = render(React.createElement(MockRoomsPanel, initial)) })
        await act(async () => fireEvent.click(buttonsNamed(renderer!.baseElement, 'New mock room')[0]))
        expect(isPwaUpdateHeld()).toBe(false)
        await act(async () => renderer!.rerender(React.createElement(MockRoomsPanel, { ...initial, roomName: '  exact room  ' })))
        expect(isPwaUpdateHeld()).toBe(true)
        await act(async () => await press(findByLabel(renderer!.baseElement, 'Create mock draft room')))
        expect((renderer!.baseElement.querySelector<HTMLElement>('[aria-label="Mock room name"]')! as HTMLInputElement).value).toBe('  exact room  ')
        expect(isPwaUpdateHeld()).toBe(true)
        await act(async () => await press(findByLabel(renderer!.baseElement, 'Create mock draft room')))
        expect([...renderer!.baseElement.querySelectorAll<HTMLElement>('[aria-label="Mock room name"]')]).toHaveLength(0)
        expect(isPwaUpdateHeld()).toBe(false)
    } finally {
        await act(async () => renderer?.unmount())
        renderer = undefined
        vi.unstubAllGlobals()
    }
})
