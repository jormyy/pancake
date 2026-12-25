import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/league/draft-room/AuctionDraftSidePanel') & typeof import('@/components/league/draft-room/AuctionIdlePanel')

const noop = () => {}
const budgets = [
    { memberId: 'me', teamName: 'E2E Team 1', remaining: 142 },
    { memberId: 'b', teamName: 'A team name that is long enough to truncate in the panel', remaining: 188 },
    { memberId: 'c', teamName: 'E2E Team 3', remaining: 9 },
] as never[]
const nomination = (id: string, order: number, status: 'sold' | 'no_bid', name: string, price: number | null, winner: string | null) => ({
    id, nominationOrder: order, nominatedAt: '2026-12-25T12:00:00Z', status, finalPrice: price, winningMemberId: winner,
    player: { displayName: name, nbaId: null, nbaTeam: 'BOS', age: 24, yearsExp: 3, careerGames: 180, injuryStatus: null, position: 'SG' },
}) as never
const closed = [nomination('n1', 1, 'sold', 'E2E Player001', 57, 'me'), nomination('n2', 2, 'no_bid', 'E2E Player002', null, null), nomination('n3', 3, 'sold', 'E2E Player003', 4, 'b')]
const byMember = new Map(budgets.map(budget => [(budget as { memberId: string }).memberId, budget])) as never
const won = new Map([['me', 1], ['b', 1]])
const side = (overrides: Record<string, unknown>) => ({
    tab: 'budgets', onTabChange: noop, budgets, closedNominations: closed, budgetByMember: byMember, wonCountByMember: won,
    myMemberId: 'me', compact: false, desktop: false, historyListHeight: 240, ...overrides,
}) as never

const result = (id: string, name: string, rank: number | null) => ({ id, display_name: name, nba_id: null, nba_team: 'LAL', position: 'PF', age: 22, years_exp: 1, career_regular_season_games: 60, injury_status: null, dynasty_rank: rank })
const controller = (status: string, currentNominatorMemberId: string, overrides: Record<string, unknown> = {}) => ({
    state: { draft: { status, nominationOrderMode: 'user_nominated', scheduledAt: '2026-12-25T12:30:00Z' }, order: [{ memberId: 'b', teamName: 'E2E Team 2' }], currentNominatorMemberId },
    realtimeConnected: true, actionsReady: true, loadError: null, nominating: false, setNominating: noop, searchQuery: '', setSearchQuery: noop,
    searchResults: [], searchError: null, searchLoading: false, submittingNom: false, handleNominate: noop, cancelNominating: noop, ...overrides,
}) as never

const suite: ParitySuite<Module> = {
    before: async () => ({
        ...await loadBefore<typeof import('@/components/league/draft-room/AuctionDraftSidePanel')>('components/league/draft-room/AuctionDraftSidePanel'),
        ...await loadBefore<typeof import('@/components/league/draft-room/AuctionIdlePanel')>('components/league/draft-room/AuctionIdlePanel'),
    }),
    after: async () => ({ ...await import('@/components/league/draft-room/AuctionDraftSidePanel'), ...await import('@/components/league/draft-room/AuctionIdlePanel') }),
    cases: [
        { name: 'side-budgets', render: ({ AuctionDraftSidePanel }) => <AuctionDraftSidePanel {...side({})} /> },
        { name: 'side-budgets-compact', render: ({ AuctionDraftSidePanel }) => <AuctionDraftSidePanel {...side({ compact: true })} /> },
        { name: 'side-history', render: ({ AuctionDraftSidePanel }) => <AuctionDraftSidePanel {...side({ tab: 'history' })} /> },
        { name: 'side-history-short', render: ({ AuctionDraftSidePanel }) => <AuctionDraftSidePanel {...side({ tab: 'history', historyListHeight: 120 })} /> },
        { name: 'side-stacked', width: 420, render: ({ AuctionDraftSidePanel }) => <AuctionDraftSidePanel {...side({ stacked: true, desktop: true })} /> },
        { name: 'side-empty', render: ({ AuctionDraftSidePanel }) => <AuctionDraftSidePanel {...side({ budgets: [], closedNominations: [], stacked: true })} /> },
        { name: 'idle-pending', render: ({ AuctionIdlePanel }) => <AuctionIdlePanel controller={controller('pending', 'b')} memberId="me" compact={false} /> },
        { name: 'idle-paused', render: ({ AuctionIdlePanel }) => <AuctionIdlePanel controller={controller('paused', 'b')} memberId="me" compact /> },
        { name: 'idle-waiting', render: ({ AuctionIdlePanel }) => <AuctionIdlePanel controller={controller('in_progress', 'b')} memberId="me" compact={false} /> },
        { name: 'idle-waiting-reconnecting', render: ({ AuctionIdlePanel }) => <AuctionIdlePanel controller={controller('in_progress', 'b', { realtimeConnected: false, loadError: 'x' })} memberId="me" compact={false} /> },
        { name: 'idle-my-turn', render: ({ AuctionIdlePanel }) => <AuctionIdlePanel controller={controller('in_progress', 'me')} memberId="me" compact={false} /> },
        { name: 'idle-my-turn-disabled', render: ({ AuctionIdlePanel }) => <AuctionIdlePanel controller={controller('in_progress', 'me', { actionsReady: false })} memberId="me" compact /> },
        { name: 'idle-search-results', render: ({ AuctionIdlePanel }) => <AuctionIdlePanel controller={controller('in_progress', 'me', {
            nominating: true, searchQuery: 'pla', searchResults: [result('p1', 'E2E Player010', 12), result('p2', 'E2E Player011', null)] })} memberId="me" compact={false} /> },
        { name: 'idle-search-empty', render: ({ AuctionIdlePanel }) => <AuctionIdlePanel controller={controller('in_progress', 'me', { nominating: true, searchQuery: 'zzz' })} memberId="me" compact /> },
        { name: 'idle-search-failed', render: ({ AuctionIdlePanel }) => <AuctionIdlePanel controller={controller('in_progress', 'me', { nominating: true, searchQuery: 'a', searchError: 'x' })} memberId="me" compact={false} /> },
    ],
}

export default suite
