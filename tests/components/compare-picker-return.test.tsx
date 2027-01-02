// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { boundary } from '../helpers/screen-view-boundary'
import { searchPayload } from '../helpers/search-view-fixture'
import { RetainedPanel } from '@/components/ui/RetainedPanel'
import { invalidateScreenView, saveScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'

const setParams = vi.fn()
const route = vi.hoisted(() => ({ params: {} as Record<string, string>, coverage: vi.fn() }))
vi.mock('@/lib/player-compare', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/player-compare')>(),
    loadCompareCoverage: route.coverage, loadComparePlayer: () => new Promise(() => {}) }))
vi.doMock('@/lib/navigation', () => ({ useIsFocused: () => true, useLocalSearchParams: () => route.params, useRouter: () => ({ setParams }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    currentLeague: { id: 'league' }, current: { id: 'member' }, membershipValidated: true, online: boundary.online,
}) }))
const { PlayerCompareSection } = await import('@/components/players/PlayerCompareSection')

const panel = (active: boolean) => <RetainedPanel active={active}><PlayerCompareSection /></RetainedPanel>
const choice = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Compare Player A' })
const advanceCheck = () => act(async () => { await vi.advanceTimersByTimeAsync(200) })

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date('2026-10-27T18:00:00Z'))
    setParams.mockClear()
    route.params = {}
    route.coverage.mockReset().mockResolvedValue({})
    boundary.read.mockResolvedValue(searchPayload())
})
afterEach(cleanup)

async function visit() {
    const view = render(panel(true))
    await act(async () => {})
    expect(choice().disabled).toBe(false)
    view.rerender(panel(false))
    return view
}

it('asks for season coverage only once the Compare panel is showing', async () => {
    route.params = { a: 'player' }
    const view = render(panel(false))
    await act(async () => {})
    expect(route.coverage).not.toHaveBeenCalled()
    await act(async () => { view.rerender(panel(true)) })
    await act(async () => { view.rerender(panel(false)) })
    await act(async () => { view.rerender(panel(true)) })
    expect(route.coverage).toHaveBeenCalledOnce()
})

it('lets a warm Compare choice open immediately during the clean version check', async () => {
    const view = await visit()
    view.rerender(panel(true))
    expect(screen.getByTestId('compare-picker-list').getAttribute('aria-busy')).toBe('false')
    fireEvent.click(choice())
    expect(setParams).toHaveBeenCalledWith({ section: 'compare', a: 'player' })
})

it('resumes an interrupted saved picker check before the first frame back', async () => {
    const original = await visit()
    original.unmount()
    const view = render(panel(true))
    expect(choice().disabled).toBe(true)
    view.rerender(panel(false))
    view.rerender(panel(true))
    expect(choice().disabled).toBe(true)
    await act(async () => {})
    fireEvent.click(choice())
    expect(setParams).toHaveBeenCalledWith({ section: 'compare', a: 'player' })
    expect(boundary.checks).toHaveBeenCalledTimes(1)
    expect(boundary.read).toHaveBeenCalledTimes(1)
})

it.each(['unverified', 'dirty', 'preview', 'offline', 'failed', 'changed'])('blocks %s Compare results on return', async situation => {
    const view = await visit()
    const scope = screenScope('players', 'league', 'member', boundary.read.mock.calls[0][0].params)
    if (situation === 'dirty' || situation === 'failed') invalidateScreenView(scope)
    if (situation === 'failed') boundary.read.mockRejectedValueOnce(new Error('Players unavailable'))
    if (situation === 'offline') boundary.online = false
    if (situation === 'changed') {
        const changed = searchPayload()
        changed.players[0].nba_team = 'MIA'
        saveScreenView(scope, changed, '2')
    }
    if (situation === 'unverified') {
        view.unmount()
        await act(async () => { render(panel(true)) })
    } else view.rerender(panel(true))
    if (situation === 'failed') {
        await advanceCheck()
        expect(screen.getByText('Players unavailable')).toBeTruthy()
    }
    if (situation === 'preview') fireEvent.change(screen.getByLabelText('Search players to compare as player 1'), { target: { value: 'Player' } })
    expect(choice().disabled).toBe(true)
    await act(async () => { fireEvent.click(choice()) })
    expect(setParams).not.toHaveBeenCalled()
})

it('waits for the clean check to finish before paging a short Compare list', async () => {
    boundary.read.mockResolvedValueOnce(searchPayload(['player'], true))
    const view = await visit()
    const list = screen.getByTestId('compare-picker-list')
    Object.defineProperty(list, 'offsetHeight', { value: 56 })
    Object.defineProperty(list.closest('.screen')!, 'clientHeight', { value: 844 })
    await act(async () => { view.rerender(panel(true)) })
    const offsets = () => boundary.read.mock.calls.map(([scope]) => scope.params.offset ?? 0)
    expect(offsets()).toEqual([0])
    await advanceCheck()
    expect(offsets()).toEqual([0, 1])
})
