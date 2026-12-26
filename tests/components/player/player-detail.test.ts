// @vitest-environment happy-dom
import { Badge } from '@/components/Badge'
import React from 'react'
import { act, render as mount, fireEvent, type RenderResult } from '@testing-library/react'
import { elements, labelOf, hintOf, findAllByTestId, findByTestId, findAllByLabel, findByLabel, textHosts, isOneLine, pressables, press, inlineStyle } from '@/tests/helpers/dom-tree'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { DynastyRankControl, PlayerHeader, dynastyRankExplanation, playerAvailability, playerBioLine, playerSummaryLine, taxiGamesLabel } from '@/components/player/PlayerHeader'
import { SeasonSelector } from '@/components/player/SeasonSelector'
import { StatsOverview } from '@/components/player/StatsOverview'
import { GameLogTable } from '@/components/player/GameLogTable'
import { headerPlayer } from '@/tests/helpers/fixtures'
import type { GameLogEntry, PlayerSeasonAverages } from '@/lib/players'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/Badge', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/Badge')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, Badge: spyComponent('Badge', original.Badge) }
})
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))

vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Card: mockHost('Card') }) })
vi.mock('@/components/ui/Sheet', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Sheet: mockHost('Sheet') }) })
vi.mock('@/components/Avatar', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Avatar: mockHost('Avatar') }) })
vi.mock('@/components/PosTag', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PosTag: mockHost('PosTag') }) })
vi.mock('@/components/player/TransactionHistory', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ TransactionHistory: mockHost('TransactionHistory') }) })
vi.mock('@/lib/format', () => ({ playerHeadshotUrl: () => null }))
vi.mock('@/lib/players', () => ({ getEligiblePositions: (player: { eligible_positions: string[] }) => player.eligible_positions }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))

let screen: RenderResult
const type = (name: string) => name as React.ElementType
const text = () => textHosts(screen.baseElement).map(node => node.textContent).flat().join(' ')
afterEach(async () => { await act(async () => screen?.unmount()); vi.useRealTimers() })
const render = async (element: React.ReactElement) => { await act(async () => { screen = mount(element) }) }

const averages: PlayerSeasonAverages = {
    gamesPlayed: 30, avgPoints: 21.2, avgRebounds: 5.3, avgAssists: 8.4, avgSteals: 1.5, avgBlocks: 0.6,
    avgTurnovers: 2.7, avgThreePointersMade: 3.8, avgMinutesPlayed: 34.9,
    avgFieldGoalsMade: 8, avgFieldGoalsAttempted: 16, avgFreeThrowsMade: 4, avgFreeThrowsAttempted: 5,
    doubleDoubles: 8, tripleDoubles: 2,
}
const game = (overrides: Partial<GameLogEntry> = {}): GameLogEntry => ({
    gameId: 'latest', gameDate: '2026-10-22', opponent: 'vs BOS', isHome: true, didNotPlay: false,
    minutes: 34, points: 24, rebounds: 5, assists: 8, steals: 2, blocks: 1, turnovers: 3,
    personalFouls: 2, fgMade: 8, fgAttempted: 16, threeMade: 3, threeAttempted: 7,
    ftMade: 5, ftAttempted: 6, plusMinus: 8, doubleDouble: false, tripleDouble: false, ...overrides,
})

const positionLine = () => textHosts(findByTestId(screen.baseElement, 'player-position-line')).map(node => node.textContent).join('')

describe('season dropdown', () => {
    it.each([{ seasons: [] }, { seasons: [2027] }])('hides the control when there is no choice: %j', async ({ seasons }) => {
        await render(React.createElement(SeasonSelector, { seasons, selectedSeason: 2027, onSelect: vi.fn() }))
        expect(screen.container.innerHTML).toBe('')
    })

    it('exposes one native web select with the selected season and numeric changes', async () => {
        const onSelect = vi.fn()
        await render(React.createElement(SeasonSelector, { seasons: [2027, 2026, 2025], selectedSeason: 2027, onSelect }))
        const select = screen.baseElement.querySelector<HTMLElement>('select')!
        expect(select.getAttribute('aria-label')).toBe('Season')
        expect((select as HTMLSelectElement).value).toBe('2027')
        expect([...select.querySelectorAll('option')].map(node => node.value)).toEqual(['2027', '2026', '2025'])
        await act(async () => { fireEvent.change(select, { target: { value: '2026' } }) })
        expect(onSelect).toHaveBeenCalledWith(2026)
        expect(pressables(screen.baseElement)).toHaveLength(0)
    })

    it('uses at least 16-pixel select text to avoid iPhone focus zoom', async () => {
        await render(React.createElement(SeasonSelector, { seasons: [2027, 2026], selectedSeason: 2027, onSelect: vi.fn() }))
        expect(Number.parseFloat(screen.baseElement.querySelector<HTMLElement>('select')!.style.fontSize)).toBeGreaterThanOrEqual(16)
    })
})

describe('player decision summary', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-24T18:00:00Z')) })
    it.each([[0, 'Rookie'], [1, 'Yr 2'], [null, '']] as const)('formats experience %s as %s', (yearsExp, expected) => {
        expect(playerSummaryLine({ birthdate: null, years_exp: yearsExp })).toBe(expected)
    })

    it('formats age and experience on the same line', () => {
        expect(playerSummaryLine({ birthdate: '2001-06-24', years_exp: 3 })).toBe('Age: 25.3 · Yr 4')
    })

    it('uses birthday wording only on the birthday', () => {
        vi.setSystemTime(new Date('2026-12-07T18:00:00Z'))
        expect(playerSummaryLine({ birthdate: '1999-12-07', years_exp: 3 })).toBe('Turns 27 today · Yr 4')
        expect(playerSummaryLine({ birthdate: '1999-12-08', years_exp: 3 })).toBe('Age: 26.9 · Yr 4')
    })
    it.each([
        [{ status: 'free_agent' as const }, 'Free agent', ['Add Player A']],
        [{ status: 'on_waivers' as const, logId: 'waiver', clearsAt: '2099-01-01' }, 'On waivers', ['Claim Player A']],
        [{ status: 'mine' as const, rosterPlayerId: 'roster' }, 'On your roster', ['Move Player A in lineup', 'Drop Player A']],
        [{ status: 'taken' as const, ownerTeamName: 'Maple Hoops' }, 'Maple Hoops', []],
    ])('shows roster status and the available actions for %j', async (rosterStatus, status, labels) => {
        await render(React.createElement(PlayerHeader, {
            player: headerPlayer({ injury_status: 'IR' }), rosterStatus, leagueActive: true,
            compact: true,
            action: labels[0] ? { label: 'Action', 'aria-label': labels[0], onClick: vi.fn(), disabled: false, busy: false } : null,
            onDrop: rosterStatus.status === 'mine' ? vi.fn() : undefined,
        }))
        expect(text()).toContain('Player A')
        expect(text()).toContain('LAL')
        expect(playerAvailability(rosterStatus).label).toBe(status)
        expect(findByTestId(screen.baseElement, 'injury-tag').textContent).toBe('IR')
        expect(positionLine()).toBe('LAL · PG · #1')
        expect(pressables(screen.baseElement).map(labelOf)).toEqual(labels)
    })

    it('keeps full names visible without layout measurements', async () => {
        await render(React.createElement(PlayerHeader, {
            player: headerPlayer({ dynasty_rank: 8, years_exp: 6, injury_status: 'IR' }),
            rosterStatus: { status: 'free_agent' }, leagueActive: true, compact: true,
        }))
        expect(instancesOf('Badge')).toHaveLength(0)
        expect(findAllByTestId(screen.baseElement, 'player-summary-line')).toHaveLength(0)
        expect(findAllByTestId(screen.baseElement, 'player-rank-control')).toHaveLength(0)
        expect(labelOf(findByTestId(screen.baseElement, 'injury-tag'))).toBe('Injured reserve')
        expect(isOneLine(findByLabel(screen.baseElement, 'Player A'))).toBe(false)
    })

    it('reserves a fixed action slot from the first frame and takes its label from props', async () => {
        const props = { player: headerPlayer(), rosterStatus: null, leagueActive: true, compact: true }
        await render(React.createElement(PlayerHeader, props))
        const slot = () => findByTestId(screen.baseElement, 'player-action-slot')
        const initialStyle = inlineStyle(slot())
        expect(slot().getAttribute('aria-busy')).toBe('true')
        expect([...slot().querySelectorAll<HTMLElement>('div')].length).toBeGreaterThan(0)
        const onClick = vi.fn()
        for (const busy of [false, true, false]) {
            await act(async () => screen.rerender(React.createElement(PlayerHeader, {
                ...props, rosterStatus: { status: 'free_agent' }, action: { label: 'Add to IR', onClick, disabled: false, busy },
            })))
            expect(inlineStyle(slot())).toEqual(initialStyle)
            const buttons = pressables(screen.baseElement)
            expect(buttons).toHaveLength(1)
            expect((buttons[0] as HTMLButtonElement).disabled).toBe(busy)
            expect(text()).toContain('Add to IR')
        }
        await act(async () => press(pressables(screen.baseElement)[0]))
        expect(onClick).toHaveBeenCalledOnce()
    })

    it.each([
        { status: { status: 'free_agent' as const }, label: 'Free agent', injury: null, action: 'Add Player A' },
        { status: { status: 'mine' as const, rosterPlayerId: 'roster' }, label: 'On your roster', injury: null, action: 'Drop Player A' },
        { status: { status: 'on_waivers' as const, logId: 'waiver', clearsAt: '2099-01-01' }, label: 'On waivers', injury: null, action: 'Claim Player A' },
        { status: { status: 'free_agent' as const }, label: 'Free agent', injury: 'OUT', action: 'Add Player A' },
    ])('shows $label with its full-size action beside the name, including injury $injury', async ({ status, label, injury, action }) => {
        const onAdd = vi.fn()
        await render(React.createElement(PlayerHeader, {
            player: headerPlayer({ injury_status: injury }), rosterStatus: status, leagueActive: true,
            compact: true, onDrop: status.status === 'mine' ? vi.fn() : undefined,
            action: { label: status.status === 'on_waivers' ? 'Claim' : status.status === 'mine' ? 'Lineup' : 'Add',
                onClick: onAdd, disabled: false, busy: false, blockedReason: status.status === 'free_agent' ? 'Add limit reached' : null },
        }))
        expect(playerAvailability(status).label).toBe(label)
        const bar = findByTestId(screen.baseElement, 'player-action-slot')
        const buttons = pressables(bar).filter(node => labelOf(node) === action)
        expect(buttons).toHaveLength(1)
        const button = buttons[0]
        if (status.status === 'free_agent') {
            await act(async () => press(button))
            expect(onAdd).toHaveBeenCalledOnce()
        }
    })

    it('formats the position line like roster rows', async () => {
        await render(React.createElement(PlayerHeader, {
            player: headerPlayer({ nba_team: 'LAC', eligible_positions: ['PG', 'SG', 'SF'], jersey_number: '30', dynasty_rank: 100, injury_status: 'IR' }),
            rosterStatus: { status: 'free_agent' }, leagueActive: true, compact: true,
        }))
        const core = findByTestId(screen.baseElement, 'player-position-line')
        expect(positionLine()).toBe('LAC · PG, SG, SF · #30')
        expect(findAllByTestId(core, 'team-logo')).toHaveLength(1)
        expect(core.querySelectorAll('.badge')).toHaveLength(0)
        expect(findAllMocks(core, 'PosTag')).toHaveLength(0)
        expect(findByTestId(screen.baseElement, 'injury-tag').textContent).toBe('IR')
    })

    it('keeps the lock inline with the team line', async () => {
        const locks = [{ assetKind: 'player', assetId: 'player', sourceKind: 'trade', sourceId: 'hidden', reason: 'Locked by trade hidden.' }] as const
        await render(React.createElement(PlayerHeader, {
            player: headerPlayer({ nba_team: 'ATL', eligible_positions: ['PG'] }),
            rosterStatus: { status: 'mine', rosterPlayerId: 'roster' },
            leagueActive: true, locks,
        }))
        const line = findByTestId(screen.baseElement, 'player-position-line')
        expect(findAllByLabel(line, 'Locked by a pending trade')).toHaveLength(1)
    })

    it('keeps ten decision stats, with fantasy points first and one season control', async () => {
        await render(React.createElement(StatsOverview, {
            averages, seasonYear: 2027, avgFantasyPoints: 42.3, columns: 5,
            seasonControl: React.createElement(SeasonSelector, { seasons: [2027, 2026], selectedSeason: 2027, onSelect: vi.fn() }),
        }))
        const cells = elements(screen.baseElement).filter(node => String(node.className ?? '').split(' ').includes('cell'))
        expect(cells).toHaveLength(10)
        expect(labelOf(cells[0])).toBe('42.3 fantasy points per game')
        for (const value of ['FP/G', 'GP', 'MIN', 'PTS', 'REB', 'AST', 'STL', 'BLK', '3PM', 'TO']) expect(text()).toContain(value)
        expect(text()).not.toContain('FG%')
        expect(text()).not.toContain('double-double')
        expect([...screen.baseElement.querySelectorAll<HTMLElement>('select')]).toHaveLength(1)
    })

})

it.each([false, true])('keeps minutes and game paging with compact=%s', async compact => {
    // Without IntersectionObserver a compact log pages from its Load more button rather than on scroll.
    vi.stubGlobal('IntersectionObserver', undefined)
    onTestFinished(() => { vi.unstubAllGlobals() })
    const onLoadMore = vi.fn()
    await render(React.createElement(GameLogTable, {
        compact, games: [game({ minutes: 34.5 }), game({ gameId: 'zero', minutes: 0 }), game({ gameId: 'missing', minutes: null }), game({ gameId: 'dnp', gameDate: '2026-10-20', didNotPlay: true })],
        fantasyPointsMap: new Map([['latest', 45.2], ['dnp', 99]]), hasMore: true, loadingMore: false, onLoadMore,
    }))
    expect(text()).toContain('MIN')
    expect(text()).toContain('34.5')
    expect(findByTestId(screen.baseElement, 'game-minutes-missing').textContent).toBe('—')
    expect(findByTestId(screen.baseElement, 'game-minutes-zero').textContent).toBe('0.0')
    expect(text()).toContain('0.0')
    expect(text().indexOf('FP')).toBeLessThan(text().indexOf('MIN'))
    expect(text()).toContain('45')
    expect(text()).toContain('DNP')
    expect(text()).not.toContain('99')
    const more = pressables(screen.baseElement)[0]
    await act(async () => press(more))
    expect(onLoadMore).toHaveBeenCalledOnce()
    await act(async () => screen.rerender(React.createElement(GameLogTable, {
        games: [game()], fantasyPointsMap: null, hasMore: true, loadingMore: true, onLoadMore,
    })))
    expect((pressables(screen.baseElement)[0] as HTMLButtonElement).disabled).toBe(true)
})

it('shows the owning team as the availability for your player', async () => {
    expect(playerAvailability({ status: 'mine', rosterPlayerId: 'roster' }, 'Maple Hoops').label).toBe('Maple Hoops')
})

it('keeps failed recent games recoverable and distinguishes empty and completed logs', async () => {
    const onRetry = vi.fn()
    const props = { games: [], fantasyPointsMap: null, hasMore: false, loadingMore: false, onLoadMore: vi.fn(), onRetry }
    await render(React.createElement(GameLogTable, { ...props, error: 'Read failed' }))
    expect(text()).toContain('Recent games unavailable.')
    expect(text()).not.toContain('No games available.')
    await act(async () => press(findByLabel(screen.baseElement, 'Retry recent games')))
    expect(onRetry).toHaveBeenCalledOnce()
    await act(async () => screen.rerender(React.createElement(GameLogTable, { ...props, loading: true })))
    expect(text()).toContain('Loading recent games…')
    expect(textHosts(screen.baseElement).filter(node => node.textContent === 'Loading recent games…')).toHaveLength(1)
    await act(async () => screen.rerender(React.createElement(GameLogTable, props)))
    expect(text()).toContain('No games available.')
    await act(async () => screen.rerender(React.createElement(GameLogTable, { ...props, games: [game()] })))
    expect(text()).toContain('All games shown.')
})

vi.mock('@/lib/alert', () => ({ showAlert: vi.fn() }))

it('names the taxi squad beside the owning team', () => {
    expect(playerAvailability({ status: 'mine', rosterPlayerId: 'roster', isOnTaxi: true }, 'Maple Hoops').label).toBe('Maple Hoops · Taxi squad')
    expect(playerAvailability({ status: 'taken', ownerTeamName: 'Owls', isOnTaxi: true }).label).toBe('Owls · Taxi squad')
    expect(playerAvailability({ status: 'taken', ownerTeamName: 'Owls' }).label).toBe('Owls')
})

it('explains a stored dynasty rank from its source and last fetch', () => {
    expect(dynastyRankExplanation('hashtagbasketball.com', '2026-10-27T23:00:00Z', 'America/Los_Angeles')).toEqual(expect.objectContaining({
        publisher: 'Hashtag Basketball',
        text: expect.stringContaining('Hashtag Basketball publishes it for a points league using a 5-season view. Pancake does not compute it.'),
    }))
    expect(dynastyRankExplanation('hashtagbasketball.com', '2026-10-27T23:00:00Z', 'America/Los_Angeles')!.text).toContain('Last updated Oct 27, 2026')
    for (const source of ['hashtagbasketball.com/points-3', 'hashtagbasketball.com/rookie', 'example.test/rankings']) {
        expect(dynastyRankExplanation(source, '2026-11-02T12:00:00Z')!.text).toBe(`Source: ${source}. Pancake does not compute it. Last updated Nov 2, 2026.`)
    }
    expect(dynastyRankExplanation(null)).toBeNull()
})

it('formats the last update in the league timezone', () => {
    expect(dynastyRankExplanation('hashtagbasketball.com', '2026-11-03T03:30:00Z', 'America/Los_Angeles')!.text).toContain('Last updated Nov 2, 2026')
    expect(dynastyRankExplanation('hashtagbasketball.com', '2026-11-03T03:30:00Z', 'America/New_York')!.text).toContain('Last updated Nov 2, 2026')
    expect(dynastyRankExplanation('hashtagbasketball.com', '2026-11-03T06:30:00Z', 'America/New_York')!.text).toContain('Last updated Nov 3, 2026')
})

it('opens the moved rank explanation on press only', async () => {
    await render(React.createElement(DynastyRankControl, { player: headerPlayer({ dynasty_rank: 12, dynasty_rank_source: 'hashtagbasketball.com', dynasty_rank_fetched_at: '2026-10-27T23:00:00Z' }) }))
    const control = findByTestId(screen.baseElement, 'player-rank-control')
    expect(labelOf(control)).toBe('Dynasty rank #12')
    expect(hintOf(control)).toContain('Pancake does not compute it.')
    // Focusing the control explains nothing; only a press opens the sheet.
    await act(async () => { fireEvent.focus(control) })
    expect(findMock(screen.baseElement, 'Sheet').props.visible).toBe(false)
    await act(async () => { press(control) })
    expect(findMock(screen.baseElement, 'Sheet').props.visible).toBe(true)
})

it('labels taxi games as plain text only when taxi applies', () => {
    expect(taxiGamesLabel(1, 41, false, 3)).toBe('Taxi: 41 GP')
    expect(taxiGamesLabel(0, null, false, 3)).toBe('Taxi: GP unknown')
    expect(taxiGamesLabel(4, 200, true, 3)).toBe('Taxi ineligible: 200 GP')
    expect(taxiGamesLabel(4, 200, false, 3)).toBeNull()
    expect(taxiGamesLabel(1, 41, false, 0)).toBeNull()
})

it('shows listed size with draft details and omits unknown fields', () => {
    expect(playerBioLine({ height_inches: 80, weight_lb: 222, draft_status: 'drafted', draft_year: 2026, draft_round: 1, draft_overall_pick: 21 })).toBe('6′8″, 222 lb · 2026 draft DET RD 1 #21')
    expect(playerBioLine({ height_inches: 75, weight_lb: 210, draft_status: 'drafted', draft_year: 2021, draft_round: 1, draft_overall_pick: 27 })).toBe('6′3″, 210 lb · 2021 draft BKN RD 1 #27')
    expect(playerBioLine({ height_inches: null, weight_lb: null, draft_status: 'drafted', draft_year: 2007, draft_round: 1, draft_overall_pick: 2 })).toBe('2007 draft SEA RD 1 #2')
    expect(playerBioLine({ height_inches: null, weight_lb: null, draft_status: 'drafted', draft_year: 2018, draft_round: 1, draft_overall_pick: 3 })).toBe('2018 draft ATL RD 1 #3')
    expect(playerBioLine({ height_inches: 80, weight_lb: 222, draft_status: 'drafted', draft_year: 2027, draft_round: 1, draft_overall_pick: 14 })).toBe('6′8″, 222 lb · 2027 draft · Rd 1, #14')
    expect(playerBioLine({ height_inches: 79, weight_lb: null, draft_status: 'undrafted', draft_year: null, draft_round: null, draft_overall_pick: null })).toBe('6′7″ · Undrafted')
    expect(playerBioLine({ height_inches: null, weight_lb: 206, draft_status: null, draft_year: null, draft_round: null, draft_overall_pick: null })).toBe('206 lb')
    expect(playerBioLine({ height_inches: null, weight_lb: null, draft_status: null, draft_year: 2024, draft_round: 2, draft_overall_pick: 39 })).toBe('')
})
