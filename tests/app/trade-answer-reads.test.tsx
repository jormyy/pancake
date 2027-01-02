// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ProposeTradeScreen from '@/components/screens/modals/propose-trade'
import { setSessionOwner } from '@/lib/session-cache-registry'
import { rosterPlayer } from '../helpers/fixtures'

const home = { id: 'home', user_id: 'owner', team_name: 'Harbor' }
const server = vi.hoisted(() => ({ offer: vi.fn(), rosters: vi.fn(), averages: vi.fn(), values: vi.fn(), rosterCheck: vi.fn() }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: home.user_id } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: home, currentLeague: { id: 'league', status: 'active', roster_size: 16, waiver_mode: 'faab' }, online: true,
}) }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/hooks/use-screen-view', () => ({ useScreenView: () => ({ data: {} }) }))
vi.mock('@/lib/league', () => ({ getLeagueMembers: async () => [home, { id: 'away', team_name: 'Comets' }], isTradingClosed: () => false }))
vi.mock('@/lib/trades', () => ({
    getCurrentSeasonId: async () => 'season', getOfferState: async () => ({ status: 'pending', replacedByTradeId: null }),
    getTradeById: server.offer, readTradeAssetLocks: () => [], getPicksForMembers: async () => ({ home: [], away: [] }),
}))
vi.mock('@/lib/roster', async () => ({ isIREligible: (await import('@pancake/core')).isIREligible, getRoster: async () => [], getRostersForMembers: server.rosters }))
vi.mock('@/lib/roster-stats', () => ({ EMPTY_AVG_MAP: new Map(), EMPTY_STATS_MAP: new Map(), getRosterStatsMaps: server.averages }))
vi.mock('@/lib/trade-player-values', () => ({ withTradeRosterValues: server.values }))
vi.mock('@/hooks/use-dynasty-trade-analysis', () => ({ useDynastyTradeAnalysis: () => ({ analysis: null, loading: false }) }))
vi.mock('@/lib/trade-legality', () => ({ previewTradeLegality: server.rosterCheck }))

const team = (id: string) => [rosterPlayer({ id, players: { ...rosterPlayer().players, id: `player-${id}`, display_name: `Player ${id}` } })]
let answer: (offer: unknown) => void
beforeEach(async () => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    setSessionOwner(home.user_id)
    server.offer.mockReturnValue(new Promise(resolve => { answer = resolve }))
    server.rosters.mockImplementation(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, team(id)])))
    server.averages.mockResolvedValue({ avgMap: new Map([['player-home', 31.5], ['player-away', 20.5]]), avgStatsMap: new Map() })
    server.values.mockImplementation(async (rosters: unknown) => rosters)
    server.rosterCheck.mockResolvedValue([])
    await act(async () => { render(<MemoryRouter initialEntries={['/propose-trade?counterTradeId=offer']}><ProposeTradeScreen /></MemoryRouter>) })
    expect(server.rosters).not.toHaveBeenCalled()
})
afterEach(() => { cleanup(); setSessionOwner(null); vi.useRealTimers() })

it('reads both teams once to answer an offer, and their averages together with their values', async () => {
    let value!: () => void
    server.values.mockImplementation((rosters: unknown) => new Promise(resolve => { value = () => resolve(rosters) }))
    await act(async () => answer({ id: 'offer', notes: '', isMultiTeam: false, participants: [], proposerMemberId: 'away', recipientMemberId: 'home', routedItems: [
        { kind: 'player', playerId: 'player-home', fromMemberId: 'home', toMemberId: 'away' },
        { kind: 'player', playerId: 'player-away', fromMemberId: 'away', toMemberId: 'home' },
    ] }))
    expect(server.averages.mock.calls).toEqual([[['player-home', 'player-away'], 'league']])
    expect(server.rosterCheck).not.toHaveBeenCalled()
    await act(async () => value())
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(server.rosterCheck).toHaveBeenCalledOnce()
    expect(server.rosters.mock.calls).toEqual([[['home', 'away'], 'league']])
    expect(server.averages).toHaveBeenCalledOnce()
    expect(document.body.textContent).toContain('Player away')
    expect(document.body.textContent).toContain('31.5')
})

it('still reads this team when the offer is gone', async () => {
    await act(async () => answer(null))
    expect(server.rosters.mock.calls).toEqual([[['home'], 'league']])
    expect(screen.queryByText(/Could not/)).toBeNull()
})
