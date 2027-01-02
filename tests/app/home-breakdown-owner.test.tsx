// @vitest-environment happy-dom
import { act, fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { boundary, bumpView } from '../helpers/screen-view-boundary'
import { homePayload, lineup } from '../helpers/home-view-fixture'

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        memberships: [{ id: 'member' }],
        current: { id: 'member', leagues: { id: 'league' } },
        currentLeague: {
            id: 'league',
            timezone: 'America/Los_Angeles',
            scoring_settings: { points: 1 },
        },
        membershipValidated: true,
    }),
}))

const first = lineup('Player One').bench[0]
const second = lineup('Player Two').bench[0]

function dailyView(day: string, swapped: boolean, points: number) {
    const [starter, reserve] = swapped ? [second, first] : [first, second]
    const stat = {
        points,
        rebounds: 0,
        assists: 0,
        steals: 0,
        blocks: 0,
        turnovers: 0,
        threeMade: 0,
        fgMade: 0,
        fgAttempted: 0,
        ftMade: 0,
        ftAttempted: 0,
        fouls: 0,
        doubleDouble: false,
        tripleDouble: false,
        minutesPlayed: 13,
        didNotPlay: false,
    }
    return {
        ...homePayload(day),
        myLineup: {
            ...lineup(''),
            starters: [{ slotType: 'PG', player: starter }],
            bench: [reserve],
        },
        liveStats: { [starter.playerId]: stat, [reserve.playerId]: { ...stat, points: 7 } },
        todaysGames: [],
        liveGames: [],
        liveBasis: [],
    }
}

it.each(['league midnight', 'a lineup change'])(
    'retires the open PG breakdown at %s',
    async (change) => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime('2026-10-28T06:59:45Z')
        vi.doMock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({}) }))
        const { default: Home } = await import('@/app/(tabs)/index')
        let points = 13
        let swapped = false
        boundary.read.mockImplementation(async ({ params }) => {
            const day = String(params.date)
            const changed = swapped || day === '2026-10-28'
            return dailyView(day, changed, changed ? 25 : points)
        })
        const screen = render(<Home />)
        try {
            fireEvent.click(await screen.findByLabelText('Score breakdown for Player One'))
            expect(screen.getByTestId('score-breakdown-total').textContent).toBe('13')
            if (change === 'league midnight') {
                boundary.hidden = true
                await act(async () => {
                    document.dispatchEvent(new Event('visibilitychange'))
                })
                vi.setSystemTime('2026-10-29T02:00:05Z')
                boundary.hidden = false
                await act(async () => {
                    document.dispatchEvent(new Event('visibilitychange'))
                })
                const day = await screen.findByLabelText(/Wednesday, October 28/)
                expect(day.getAttribute('aria-current')).toBe('date')
            } else {
                points = 15
                await act(() => bumpView('league', 'lineup', ['weekly_lineups']))
                expect(screen.getByTestId('score-breakdown-total').textContent).toBe('15')
                swapped = true
                await act(() => bumpView('league', 'lineup', ['weekly_lineups']))
            }
            expect(screen.getByTestId('matchup-daily-total-left').textContent).toBe('25')
            expect(screen.queryByTestId('score-breakdown-total')?.textContent).toBeUndefined()
            expect(screen.queryByRole('dialog')).toBeNull()
            fireEvent.click(screen.getByLabelText('Score breakdown for Player Two'))
            expect(screen.getByTestId('score-breakdown-total').textContent).toBe('25')
        } finally {
            screen.unmount()
            vi.doUnmock('@/lib/navigation')
        }
    },
)
