// @vitest-environment happy-dom
import React from 'react'
import { jsx } from 'react/jsx-runtime'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useLeagueScreenState } from '@/hooks/use-league-screen-state'

const boundary = vi.hoisted(() => ({ params: {} as { tab?: string }, push: vi.fn(), setParams: vi.fn() }))
vi.mock('@/lib/navigation', () => ({ useLocalSearchParams: () => boundary.params, useRouter: () => ({ push: boundary.push, setParams: boundary.setParams }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league' }, membershipValidated: true }) }))
vi.mock('@/hooks/use-league-tab-resources', () => ({ useLeagueTabResources: () => ({ activeDraftLoaded: true }) }))
vi.mock('@/hooks/use-league-draft-controller', () => ({ useLeagueDraftController: () => ({}) }))
vi.mock('@/hooks/use-mock-rooms-controller', () => ({ useMockRoomsController: () => ({}) }))
vi.mock('@/lib/invite-share', () => ({ shareInviteMessage: vi.fn() }))
let screen: RenderResult
let state!: ReturnType<typeof useLeagueScreenState>
function Controller() { state = useLeagueScreenState(); return null }
afterEach(async () => { await act(async () => screen?.unmount()); boundary.params = {}; vi.clearAllMocks() })
it('opens Standings and returns there on a fresh League entry', async () => {
    await act(async () => { screen = render(React.createElement(Controller)) })
    expect(state.tab).toBe('results')
    await act(async () => state.handleTabChange('history'))
    expect(state.tab).toBe('history')
    expect(boundary.setParams).toHaveBeenCalledWith({ tab: 'history' })
    boundary.params = { tab: 'history' }
    await act(async () => screen.rerender(React.createElement(Controller)))
    boundary.params = {}
    await act(async () => screen.rerender(React.createElement(Controller)))
    expect(state.tab).toBe('results')
})
it.each([
    ['results', 'results'], ['standings', 'results'], ['schedule', 'schedule'], ['bracket', 'bracket'], ['playoffs', 'bracket'],
    ['picks', 'picks'], ['draftBoard', 'picks'], ['draft-board', 'picks'],
    ['draft', 'draft'], ['auctions', 'draft'], ['mockRooms', 'draft'], ['mock-rooms', 'draft'],
    ['seasons', 'seasons'], ['history', 'history'], ['activity', 'history'], ['settings', 'settings'],
])('preserves saved League link %s as %s without pushing a room or replacing the link', async (tab, section) => {
    boundary.params = { tab }
    await act(async () => { screen = render(React.createElement(Controller)) })
    expect(state.tab).toBe(section)
    expect(boundary.push).not.toHaveBeenCalled()
    expect(boundary.setParams).not.toHaveBeenCalled()
})
it('opens Playoffs inside League without pushing a modal', async () => {
    await act(async () => { screen = render(React.createElement(Controller)) })
    await act(async () => state.handleTabChange('bracket'))
    expect(boundary.push).not.toHaveBeenCalled()
    expect(boundary.setParams).toHaveBeenCalledWith({ tab: 'bracket' })
    expect(state.tab).toBe('bracket')
    await act(async () => state.openBracket())
    expect(boundary.push).not.toHaveBeenCalled()
})

// A kept League tab resumes the visit; an explicit section on return still takes priority.
it('returns from Roster to the same Schedule panel unless a link names a different section', () => {
    const panel = (mode: 'visible' | 'hidden') => jsx(React.Activity, { mode, children: jsx(Controller, {}) })
    boundary.params = { tab: 'schedule' }
    screen = render(panel('visible'))
    screen.rerender(panel('hidden'))
    boundary.params = {}
    screen.rerender(panel('visible'))
    expect(state.tab).toBe('schedule')
    screen.rerender(panel('hidden'))
    boundary.params = { tab: 'settings' }
    screen.rerender(panel('visible'))
    expect(state.tab).toBe('settings')
})
