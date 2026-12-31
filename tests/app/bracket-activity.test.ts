// @vitest-environment happy-dom
import { clearPersistentCaches } from '@/lib/persistent-cache'
import React from 'react'
import { act, render as mount, fireEvent, within, type RenderResult } from '@testing-library/react'
import { elements, findAllByText } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { beforeEach, expect, it, vi } from 'vitest'
import { LeaguePlayoffs } from '@/components/league/LeaguePlayoffs'
import type { StandingRow } from '@/lib/scoring'
import LegacyBracketScreen from '@/app/(modals)/bracket'

function BracketScreen() { return React.createElement(LeaguePlayoffs, { standings: [], playoffEntrants: 4 }) }

const state = vi.hoisted(() => ({ active: true, epoch: 0, getBracket: vi.fn(), dismissTo: vi.fn(), replace: vi.fn(), push: vi.fn() }))
vi.mock('@/components/league/draft-room/useDraftActivity', () => {
    const gate = { canRead: () => state.active, capture: () => state.epoch,
        isCurrent: (epoch: number) => state.active && epoch === state.epoch }
    return { useDraftActivity: () => ({ ...gate, epoch: state.epoch }) }
})
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1200, height: 900 }) }))
vi.mock('@/lib/navigation', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Redirect: mockHost('Redirect'), Stack: { Screen: () => null }, useRouter: () => ({ replace: state.replace, dismissTo: state.dismissTo, push: state.push }) }) })
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league' } }) }))
vi.mock('@/components/Motion', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PressButton: mockHost('PressButton') }) })
vi.mock('@/components/ui/Badge', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Badge: mockHost('Badge') }) })
vi.mock('@/lib/bracket', () => ({ getPlayoffBracket: state.getBracket }))
vi.mock('@/lib/format', () => ({ formatAvgPoints: String, formatPoints: String }))
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/components/ui/ModalScreen', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ModalScreen: mockHost('ModalScreen') }) })
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ErrorBanner: mockHost('ErrorBanner'), LoadingState: mockHost('LoadingState'), usePageMetrics: () => ({ padX: 16, usableWidth: 1200 }) }) })
beforeEach(() => { clearPersistentCaches(); vi.clearAllMocks(); state.active = true; state.epoch = 0; state.getBracket.mockResolvedValue(null) })
it('defers bracket reads until the visible connected route returns', async () => {
    state.active = false
    let view!: RenderResult
    await act(async () => { view = mount(React.createElement(BracketScreen)) })
    expect(state.getBracket).not.toHaveBeenCalled()
    state.active = true; state.epoch += 1
    await act(async () => view.rerender(React.createElement(BracketScreen)))
    expect(state.getBracket).toHaveBeenCalledTimes(1)
    await act(async () => view.unmount())
})
it('discards a bracket reply after suspension and replays one refresh', async () => {
    let finish!: (value: null) => void
    state.getBracket.mockReturnValueOnce(new Promise<null>(resolve => { finish = resolve }))
    let view!: RenderResult
    await act(async () => { view = mount(React.createElement(BracketScreen)) })
    state.active = false; state.epoch += 1
    await act(async () => view.rerender(React.createElement(BracketScreen)))
    await act(async () => finish(null))
    expect(findAllByText(view.baseElement, 'Playoff projection unavailable')).toHaveLength(0)
    state.active = true; state.epoch += 1
    await act(async () => view.rerender(React.createElement(BracketScreen)))
    expect(state.getBracket).toHaveBeenCalledTimes(2)
    expect(findAllByText(view.baseElement, 'Playoff projection unavailable')).toHaveLength(1)
    await act(async () => view.unmount())
})
it('keeps settled empty content visible through revalidation and a failed refresh', async () => {
    let view!: RenderResult
    await act(async () => { view = mount(React.createElement(BracketScreen)) })
    let fail!: (error: Error) => void
    state.getBracket.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    state.epoch += 1
    await act(async () => view.rerender(React.createElement(BracketScreen)))
    expect(findAllMocks(view.baseElement, 'LoadingState')).toHaveLength(0)
    expect(findAllByText(view.baseElement, 'Playoff projection unavailable')[0].textContent).toBe('Playoff projection unavailable')
    expect(elements(view.baseElement).filter(node => node.getAttribute('aria-busy') === 'true')).toHaveLength(1)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => fail(new Error('offline')))
    expect(findAllByText(view.baseElement, 'Playoff projection unavailable')[0].textContent).toBe('Playoff projection unavailable')
    const banner = findMock(view.baseElement, 'ErrorBanner')
    expect(banner.props.message).toBe('Could not refresh the bracket.')
    state.getBracket.mockResolvedValue(null)
    await act(async () => banner.props.onRetry())
    expect(findAllMocks(view.baseElement, 'ErrorBanner')).toHaveLength(0)
    await act(async () => view.unmount())
    error.mockRestore()
})
it('paints a saved bracket answer immediately on remount while the next read is pending', async () => {
    let view!: RenderResult
    await act(async () => { view = mount(React.createElement(BracketScreen)) })
    await act(async () => view.unmount())
    state.getBracket.mockReturnValue(new Promise(() => {}))
    await act(async () => { view = mount(React.createElement(BracketScreen)) })
    expect(findAllMocks(view.baseElement, 'LoadingState')).toHaveLength(0)
    expect(findAllByText(view.baseElement, 'Playoff projection unavailable')[0].textContent).toBe('Playoff projection unavailable')
    await act(async () => view.unmount())
})

it('redirects old bracket links into League Playoffs', async () => {
    let view!: RenderResult
    await act(async () => { view = mount(React.createElement(LegacyBracketScreen)) })
    expect(findMock(view.baseElement, 'Redirect').props.href).toBe('/league?tab=bracket')
    expect(state.getBracket).not.toHaveBeenCalled()
    await act(async () => view.unmount())
})

it('keeps both quarterfinals available when the semifinals start and opens the selected game', async () => {
    const first = { id: 'q1', round: 'quarterfinal', weekNumber: 19, homeId: 'member', homeName: 'Owls', homePoints: 12, awayId: 'other', awayName: 'Foxes', awayPoints: 9, winnerId: 'member', isFinalized: true }
    const second = { ...first, id: 'q2', homeId: 'third', homeName: 'Comets', awayId: 'fourth', awayName: 'Suns', winnerId: 'third' }
    const semi = { ...first, id: 's1', round: 'semifinal', weekNumber: 20, awayId: 'seed', awayName: 'Stars', winnerId: null, isFinalized: false }
    state.getBracket.mockResolvedValue({ quarterfinals: [first, second], semifinals: [semi], final: null, champion: null })
    let view!: RenderResult
    await act(async () => { view = mount(React.createElement(LeaguePlayoffs, { standings: [], playoffEntrants: 6 })) })
    try {
        const round = within(view.getByRole('list', { name: 'Quarterfinals matchups' }))
        expect(round.getByLabelText('Open Owls versus Foxes')).toBeTruthy()
        expect(view.getByLabelText('Open Owls versus Stars')).toBeTruthy()
        await act(async () => fireEvent.click(round.getByLabelText('Open Comets versus Suns')))
        expect(state.push).toHaveBeenCalledExactlyOnceWith('/matchup?matchupId=q2')
    } finally {
        await act(async () => view.unmount())
    }
})

it('shows labeled projections inline and switches to actual cards after standings refresh', async () => {
    const standings: StandingRow[] = Array.from({ length: 4 }, (_, index) => ({ memberId: `team-${index}`, teamName: `Team ${index}`, wins: 4 - index, losses: index, ties: 0, pointsFor: 100, maxPointsFor: 200, pointsAgainst: 100 }))
    const render = (rows: StandingRow[]) => React.createElement(LeaguePlayoffs, { standings: rows, playoffEntrants: 4 })
    let view!: RenderResult
    await act(async () => { view = mount(render(standings)) })
    expect(findAllByText(view.baseElement, 'Projected bracket — based on current standings')).toHaveLength(1)
    expect(findAllByText(view.baseElement, '4 playoff teams · 0 first-round byes')).toHaveLength(1)
    expect(findAllMocks(view.baseElement, 'ModalScreen')).toHaveLength(0)
    expect(findAllMocks(view.baseElement, 'PressButton')).toHaveLength(0)
    state.getBracket.mockResolvedValue({ quarterfinals: [], semifinals: [], final: { id: 'actual', round: 'final', weekNumber: 20, homeId: 'member', homeName: 'Owls', homePoints: 12, awayId: 'other', awayName: 'Foxes', awayPoints: 9, winnerId: null, isFinalized: false }, champion: null })
    await act(async () => view.rerender(render([...standings])))
    expect(findAllByText(view.baseElement, 'Projected bracket — based on current standings')).toHaveLength(0)
    expect(view.baseElement.querySelector<HTMLElement>('[aria-label="Open Owls versus Foxes"]')!).toBeTruthy()
    await act(async () => view.unmount())
})
