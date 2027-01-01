// @vitest-environment happy-dom
import { boundary, held } from '../helpers/screen-view-boundary'
import { homePayload, lineup } from '../helpers/home-view-fixture'
import { act, fireEvent, render } from '@testing-library/react'
import { Profiler } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    memberships: [{ id: 'member' }], current: { id: 'member', leagues: { id: 'league' } }, currentLeague: { id: 'league' }, membershipValidated: true,
}) }))

// Matchup navigation must commit visible rows and controls without first building an offscreen bench.
it.each([[390, 844, false], [1440, 900, false], [1440, 1200, true]] as const)('prioritizes visible lineups and day feedback at %i×%i', async (w, height, benchVisible) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-27T14:00:00Z'))
    vi.doMock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({}) }))
    const { default: Home } = await import('@/app/(tabs)/index')
    const initial = { ...homePayload('2026-10-27'), teamMatchups: { BOS: { opponent: 'NYK', isHome: true, statusLabel: 'Q3 4:15' } } }
    initial.weekDays.push({ ...initial.weekDays[0], date: '2026-10-28', dayLabel: 'W', dateNum: 28, isToday: false })
    const guard = lineup('Jrue Holiday').bench[0]
    const starters = ['PG', 'SG', 'G', 'SF', 'PF', 'F', 'C', 'UTIL', 'UTIL', 'UTIL'].map((slotType, i) => ({ slotType, player: i ? null : guard }))
    initial.myLineup = { ...lineup('Derrick White'), starters }
    const next = held<typeof initial>()
    boundary.read.mockResolvedValueOnce(initial).mockReturnValue(next.promise)
    const viewport = Object.assign(new EventTarget(), { height, scale: 1 })
    const width = vi.fn(() => w)
    vi.stubGlobal('visualViewport', Object.defineProperty(viewport, 'width', { get: width }))
    const commits: boolean[] = []
    const observe = () => {
        if (document.querySelector('[data-testid="matchup-daily-total"]')) commits.push(Boolean(document.querySelector('[aria-label="Bench"]')))
    }
    const screen = render(<Profiler id="Matchup" onRender={observe}><Home /></Profiler>)
    try {
        const wednesday = await screen.findByRole('button', { name: /Wednesday, October 28/ })
        const reserve = await screen.findByLabelText('Open Derrick White player profile')
        expect(commits[0]).toBe(benchVisible)
        expect(screen.getByLabelText('Open Jrue Holiday player profile')).toBeTruthy()
        const opponent = screen.getAllByLabelText('BOS vs NYK Q3 4:15')[0]
        expect(width).toHaveBeenCalled()
        width.mockClear()
        fireEvent.click(wednesday)
        expect(wednesday.getAttribute('aria-current')).toBe('date')
        expect(width).not.toHaveBeenCalled()
        expect(screen.getByText('Loading lineup…')).toBeTruthy()
        // Keep the previous players in place without passing off the old day's totals as Wednesday's.
        expect(screen.getByLabelText('Open Derrick White player profile')).toBe(reserve)
        const previous = reserve.closest<HTMLElement>('[inert]')
        expect(previous).not.toBeNull()
        expect(previous?.style.visibility).not.toBe('hidden')
        expect(screen.getAllByLabelText('BOS vs NYK')[0]).toBe(opponent)
        expect(screen.getByText('Previous starters')).toBeTruthy()
        expect(screen.queryByText('Q3 4:15')).toBeNull()
        expect(screen.getByTestId('matchup-daily-total-left').textContent).toBe('—')
        await act(async () => next.resolve({ ...initial, selectedDate: '2026-10-28', myLineup: lineup('Jaylen Brown'),
            teamMatchups: { BOS: { opponent: 'TOR', isHome: false, statusLabel: 'Final' } } }))
        expect(screen.getAllByLabelText('BOS @ TOR Final').length).toBeGreaterThan(0)
        expect(screen.queryByText('Previous starters')).toBeNull()
        expect(screen.getByLabelText('Open Jaylen Brown player profile').closest('[inert]')).toBeNull()
        expect(screen.queryByLabelText('Open Derrick White player profile')).toBeNull()
    } finally { screen.unmount(); vi.doUnmock('@/lib/navigation') }
})

it('shows a status instead of an empty matchup until the newly selected opponent arrives', async () => {
    let matchupId = 'boston'
    vi.doMock('@/lib/navigation', () => ({
        useIsFocused: () => true, useRouter: () => ({}), useLocalSearchParams: () => ({ matchupId }),
    }))
    const { default: Matchup } = await import('@/components/screens/modals/matchup')
    const first = homePayload()
    const next = held<typeof first>()
    boundary.read.mockResolvedValueOnce({ ...first, matchup: { ...first.matchup, id: matchupId }, myLineup: lineup('Derrick White') }).mockReturnValue(next.promise)
    const screen = render(<Matchup />, { wrapper: MemoryRouter })
    try {
        await screen.findByLabelText('Open Derrick White player profile')
        matchupId = 'new-york'
        screen.rerender(<Matchup />)
        expect(screen.queryByLabelText('Open Derrick White player profile')).toBeNull()
        expect(screen.getByRole('status').textContent).toBe('Loading matchup…')
        await act(async () => next.resolve({ ...first, matchup: { ...first.matchup!, id: matchupId }, myLineup: lineup('Jalen Brunson') }))
        expect(screen.getByLabelText('Open Jalen Brunson player profile')).toBeTruthy()
        expect(screen.queryByRole('status')).toBeNull()
    } finally { screen.unmount(); vi.doUnmock('@/lib/navigation') }
})
