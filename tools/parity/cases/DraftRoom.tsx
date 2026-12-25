import { View } from 'react-native'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/league/draft-room/AuctionLivePanel') & typeof import('@/components/league/draft-room/DraftAdminBar')
    & typeof import('@/components/league/draft-room/RookiePickRow') & typeof import('@/components/league/draft-room/DraftNotFoundState')

const files = ['AuctionLivePanel', 'DraftAdminBar', 'RookiePickRow', 'DraftNotFoundState'] as const
const noop = () => {}
const bid = (id: string, memberId: string, teamName: string, amount: number) => ({ id, memberId, teamName, amount, placedAt: '2026-12-25T12:01:00Z' })
const controller = (overrides: Record<string, unknown> = {}, nomination: Record<string, unknown> = {}, draft: Record<string, unknown> = {}) => ({
    state: {
        draft: { status: 'in_progress', isMock: true, ...draft },
        activeBids: [bid('b2', 'other', 'Other team', 14), bid('b1', 'me', 'E2E Team 1', 9)],
        openNomination: { currentBidAmount: 14, currentBidderId: 'other', nominatingMemberId: 'other', currentBidToTaxi: false,
            player: { displayName: 'E2E Player010', nbaTeam: 'BOS', position: 'SF', age: 24, yearsExp: 2 }, ...nomination },
    },
    budgetByMember: new Map([['me', { remaining: 186, teamName: 'E2E Team 1' }], ['other', { remaining: 120, teamName: 'Other team' }]]),
    bidText: '15', setBidText: noop, timeLeft: 41, realtimeConnected: true, actionsReady: true, bidding: false, withdrawing: false,
    bidToTaxi: false, setBidToTaxi: noop, handleBid: noop, handleWithdraw: noop, ...overrides,
}) as never
const pick = (overallPick: number, memberId: string, teamName: string, extra: object = {}) => ({ overallPick, round: 1, pickInRound: overallPick, memberId, teamName, ...extra }) as never

const suite: ParitySuite<Module> = {
    before: async () => Object.assign({}, ...await Promise.all(files.map(file => loadBefore(`components/league/draft-room/${file}`)))) as Module,
    after: async () => Object.assign({}, ...await Promise.all([
        import('@/components/league/draft-room/AuctionLivePanel'), import('@/components/league/draft-room/DraftAdminBar'),
        import('@/components/league/draft-room/RookiePickRow'), import('@/components/league/draft-room/DraftNotFoundState'),
    ])) as Module,
    cases: [
        { name: 'live-bidding', render: ({ AuctionLivePanel }) => <AuctionLivePanel controller={controller()} memberId="me" compact={false} /> },
        { name: 'live-leading-urgent', render: ({ AuctionLivePanel }) => <AuctionLivePanel controller={controller({ timeLeft: 6 }, { currentBidderId: 'me', currentBidToTaxi: true })} memberId="me" compact={false} /> },
        { name: 'live-paused', render: ({ AuctionLivePanel }) => <AuctionLivePanel controller={controller({}, {}, { status: 'paused' })} memberId="me" compact={false} /> },
        { name: 'live-no-bids', render: ({ AuctionLivePanel }) => { const c = controller({ bidText: '1' }, { currentBidAmount: 0, currentBidderId: null, nominatingMemberId: 'me' }) as { state: { activeBids: unknown[] } }; c.state.activeBids = []; return <AuctionLivePanel controller={c as never} memberId="me" compact={false} /> } },
        { name: 'live-compact', width: 440, render: ({ AuctionLivePanel }) => <AuctionLivePanel controller={controller({ bidText: 'x' })} memberId="me" compact /> },
        { name: 'admin-bars', render: ({ DraftAdminBar }) => <View style={{ gap: 8 }}>
            <DraftAdminBar isPaused={false} onPause={noop} onResume={noop} onReset={noop} onStop={noop} />
            <DraftAdminBar isPaused inline showLabel={false} disabled onPause={noop} onResume={noop} onReset={noop} onStop={noop} />
            <DraftAdminBar isPaused={false} showPause={false} onPause={noop} onResume={noop} onReset={noop} onStop={noop} />
        </View> },
        { name: 'pick-rows', render: ({ RookiePickRow }) => <View>
            <RookiePickRow item={pick(1, 'me', 'E2E Team 1', { player: { id: 'p', displayName: 'Rookie One', nbaTeam: 'BOS', position: 'SG', yearsExp: 0, careerGames: 0 } })} myMemberId="me" nextPick={null} />
            <RookiePickRow item={pick(2, 'b', 'A long team name that needs to wrap across lines', { originalMemberId: 'c', originalTeamName: 'Gamma', swap: { status: 'exercised', holderTeamName: 'Beta', counterpartyTeamName: 'Alpha' } })} myMemberId="me" nextPick={pick(2, 'b', 'x')} />
            <RookiePickRow item={pick(3, 'c', 'Gamma', { skippedAt: '2026-12-25T00:00:00Z' })} myMemberId="me" nextPick={null} />
            <RookiePickRow item={pick(4, 'me', 'E2E Team 1', { round: 2, pickInRound: 1, swap: { status: 'pending', holderTeamName: 'E2E Team 1' } })} myMemberId="me" nextPick={null} />
        </View> },
        { name: 'not-found', render: ({ DraftNotFoundState }) => <View style={{ height: 240 }}><DraftNotFoundState onBack={noop} /></View> },
    ],
}

export default suite
