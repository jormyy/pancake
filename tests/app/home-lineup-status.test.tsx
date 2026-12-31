// @vitest-environment happy-dom
import { boundary, bumpView } from '../helpers/screen-view-boundary'
import { homePayload, lineup } from '../helpers/home-view-fixture'
import { act, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    memberships: [{ id: 'member' }], current: { id: 'member', leagues: { id: 'league' } }, currentLeague: { id: 'league' }, membershipValidated: true,
}) }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 1200, height: 900 }) }))

const today = '2026-10-27', tomorrow = '2026-10-28'
const game = { id: 'live', game_date: today, home_team: 'BOS', away_team: 'NYK', status: 'InProgress', game_status_text: 'Q2 4:15' }
function matchup(date: string, injuryStatus: string | null) {
    const base = homePayload(date)
    const player = { ...lineup('Guard').bench[0], injuryStatus }
    return {
        ...base, context: { ...base.context, version: boundary.version },
        myLineup: { ...lineup(''), starters: [{ slotType: 'PG', player }] }, oppLineup: lineup(''),
        weekDays: [today, tomorrow].map((day, i) => ({ ...base.weekDays[0], date: day, dateNum: 27 + i,
            dayLabel: i ? 'W' : 'Today', isToday: !i, hasGames: true, playingTeams: ['BOS'] })),
        liveGames: [game], todaysGames: date === today ? [game] : [
            { id: 'next', game_date: tomorrow, home_team: 'TOR', away_team: 'BOS', status: 'Scheduled' },
        ],
    }
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-28T00:00:00Z'))
    vi.doUnmock('@/lib/navigation')
})

it('shows a live team without claiming the injured guard played, then drops LIVE on tomorrow’s lineup', async () => {
    const { default: Home } = await import('@/app/(tabs)/index')
    boundary.read.mockImplementation(async scope => matchup(String(scope.params.date), 'GTD'))
    const page = render(<MemoryRouter><Home /></MemoryRouter>)
    try {
        await page.findByText('LIVE')
        expect(page.getByText('DTD')).toBeTruthy()
        expect(page.queryByLabelText('On court')).toBeNull()
        expect(page.queryByText(/In game/i)).toBeNull()
        fireEvent.click(page.getByRole('button', { name: /Wednesday, October 28/ }))
        await page.findByLabelText(/BOS @ TOR/)
        expect(page.queryByText('LIVE')).toBeNull()
    } finally { page.unmount() }
})

it('shows a newly reported unfamiliar injury code on the mounted lineup', async () => {
    const { default: Home } = await import('@/app/(tabs)/index')
    boundary.read.mockImplementation(async () => matchup(today, boundary.version === '1' ? null : 'SUS'))
    const page = render(<MemoryRouter><Home /></MemoryRouter>)
    try {
        await page.findByLabelText('Open Guard player profile')
        expect(page.queryByText('SUS')).toBeNull()
        await act(async () => bumpView('league', 'players', ['players']))
        expect(page.getByText('SUS')).toBeTruthy()
    } finally { page.unmount() }
})
