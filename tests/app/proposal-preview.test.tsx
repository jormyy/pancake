// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Profiler } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import ProposeTradeScreen from '@/components/screens/modals/propose-trade'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { previewTradeLegality } from '@/lib/trade-legality'
import { proposeTrade, type TradeRosterPreview } from '@/lib/trades'
import { rosterPlayer } from '../helpers/fixtures'

const home = { id: 'home', user_id: 'owner', team_name: 'Harbor' }
const player = (id: string, name: string) =>
    rosterPlayer({
        id,
        players: { ...rosterPlayer().players, id, display_name: name },
    })
const roster = [player('offer', 'Alex Lake'), player('drop', 'Eli Brooks')]
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: home.user_id } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({
        current: home,
        currentLeague: { id: 'league', status: 'active', roster_size: 16, waiver_mode: 'faab' },
        online: true,
    }),
}))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: {} }) }))
vi.mock('@/lib/league', () => ({
    getLeagueMembers: async () => [home, { id: 'away', team_name: 'Comets' }],
    isTradingClosed: () => false,
}))
vi.mock('@/lib/trades', () => ({
    getCurrentSeasonId: async () => 'season',
    readTradeAssetLocks: () => [],
    proposeTrade: vi.fn(),
    getPicksForMembers: async () => ({ home: [], away: [] }),
    counterTrade: vi.fn(),
    editTrade: vi.fn(),
}))
vi.mock('@/lib/roster', async () => ({
    isIREligible: (await import('@pancake/core')).isIREligible,
    getRoster: async () => roster,
    getRostersForMembers: async () => ({ home: roster, away: [player('request', 'Taylor Lee')] }),
}))
vi.mock('@/lib/roster-stats', () => ({
    EMPTY_AVG_MAP: new Map(),
    EMPTY_STATS_MAP: new Map(),
    getRosterStatsMaps: async () => ({ avgMap: new Map(), avgStatsMap: new Map() }),
}))
vi.mock('@/lib/trade-player-values', () => ({ withTradeRosterValues: (rows: unknown) => rows }))
vi.mock('@/hooks/use-dynasty-trade-analysis', () => ({
    useDynastyTradeAnalysis: () => ({ analysis: null, loading: false }),
}))
vi.mock('@/lib/trade-legality', () => ({ previewTradeLegality: vi.fn() }))
vi.mock('@/lib/alert', () => ({ showSuccess: vi.fn() }))

afterEach(() => {
    cleanup()
    setSessionOwner(null)
    vi.useRealTimers()
})

it('holds Send from the first drop render through the matching check, then preflights and sends that plan once', async () => {
    vi.useFakeTimers()
    setSessionOwner(home.user_id)
    const valid: TradeRosterPreview = {
        memberId: home.id,
        teamName: home.team_name,
        legal: true,
        error: null,
        limits: { active: 16, ir: 0, taxi: 0 },
        roster: [],
        drops: [],
        moves: [],
    }
    const preview = vi.mocked(previewTradeLegality).mockResolvedValue([valid])
    const commits: { disabled: boolean; status: string | null }[] = []
    const send = () => screen.getByLabelText<HTMLButtonElement>('Send')
    const drop = () => screen.getByLabelText<HTMLButtonElement>('Drop Eli Brooks at completion')
    // A settled DOM read misses the commit before passive effects clear the previous approval.
    const observe = () => {
        if (
            screen
                .queryByLabelText('Drop Eli Brooks at completion')
                ?.getAttribute('aria-checked') === 'true'
        ) {
            commits.push({
                disabled: send().disabled,
                status: screen.getByTestId('trade-roster-status').textContent,
            })
        }
    }
    await act(async () => {
        render(
            <MemoryRouter initialEntries={['/propose-trade?recipientMemberId=away']}>
                <Profiler id="review" onRender={observe}>
                    <ProposeTradeScreen />
                </Profiler>
            </MemoryRouter>,
        )
    })
    const click = async (button: HTMLElement) =>
        act(async () => {
            fireEvent.click(button, { detail: 1 })
        })
    const check = () =>
        act(async () => {
            await vi.advanceTimersByTimeAsync(200)
        })
    for (const [team, id] of [
        ['home', 'offer'],
        ['away', 'request'],
    ]) {
        await click(screen.getByTestId(`trade-add-assets-${team}`))
        await click(screen.getByTestId(`trade-${team}-player-${id}`))
        await click(screen.getAllByLabelText('Close').at(-1)!)
    }
    await click(screen.getByLabelText('Review trade proposal'))
    await check()
    expect(send().disabled).toBe(false)
    expect(preview.mock.lastCall?.[0].plans?.home.dropPlayerIds).toEqual([])

    const pending = Promise.withResolvers<TradeRosterPreview[]>()
    preview.mockReturnValueOnce(pending.promise)
    await click(drop())
    await check()
    expect(commits.length).toBeGreaterThan(0)
    for (const commit of commits)
        expect.soft(commit).toEqual({ disabled: true, status: 'Checking roster…' })
    const namedSend = () =>
        screen.queryByRole('button', { name: 'Send', description: /Drop Eli Brooks/ })
    expect.soft(namedSend()).not.toBeNull()
    const terms = preview.mock.lastCall?.[0]
    expect(terms?.plans?.home.dropPlayerIds).toEqual(['drop'])
    await click(send())
    expect(preview).toHaveBeenCalledTimes(2)
    expect(proposeTrade).not.toHaveBeenCalled()

    const approved = { ...valid, drops: [{ playerId: 'drop', name: 'Eli Brooks' }] }
    await act(async () => pending.resolve([approved]))
    expect(send().disabled).toBe(false)
    expect.soft(namedSend()).not.toBeNull()
    const preflight = Promise.withResolvers<TradeRosterPreview[]>()
    preview.mockReturnValueOnce(preflight.promise)
    await click(send())
    expect(preview).toHaveBeenCalledTimes(3)
    expect(preview).toHaveBeenLastCalledWith(terms)
    expect(proposeTrade).not.toHaveBeenCalled()
    await act(async () => preflight.resolve([approved]))
    expect(proposeTrade).toHaveBeenCalledTimes(1)
    expect(vi.mocked(proposeTrade).mock.calls[0][9]?.rosterPlan).toEqual(terms?.plans?.home)
})
