import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { View } from 'react-native'
import { rosterPlayer, trade } from '@/tests/helpers/fixtures'
import { storedDraftYear } from '@/lib/picks'
import type { Trade, TradeBlockItem } from '@/lib/trades'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/trades/MultiTeamTradeOverview') & typeof import('@/components/trades/TradeCard')
    & typeof import('@/components/trades/TradeDetailsPanel') & typeof import('@/components/trades/TradeListRow')

const files = ['MultiTeamTradeOverview', 'TradeCard', 'TradeDetailsPanel', 'TradeListRow'] as const
const noop = () => {}
const save = async () => true
const player = (playerId: string, playerName: string, fromMemberId: string, toMemberId: string, extra: object = {}) => ({
    kind: 'player' as const, playerId, playerName, position: 'SG', nbaTeam: 'BOS', fromMemberId, toMemberId, yearsExp: 3, careerGames: 180,
    avgFantasyPoints: 31.4, avgMinutesPlayed: 29.5, ...extra })
const pick = (pickId: string, round: number, original: string, fromMemberId: string, toMemberId: string) => ({
    kind: 'pick' as const, pickId, seasonYear: storedDraftYear(2028), round, originalTeamName: original, fromMemberId, toMemberId })
const faab = (amount: number, fromMemberId: string, toMemberId: string) => ({ kind: 'faab' as const, amount, fromMemberId, toMemberId })
const twoTeam = (overrides: Partial<Trade> = {}) => trade({
    status: 'pending', proposerMemberId: 'member-b', recipientMemberId: 'member-a', proposerTeamName: 'Team B', recipientTeamName: 'Team A',
    expiresAt: '2026-12-28T12:00:00Z', notes: 'Looking to shake up the frontcourt before the deadline',
    routedItems: [player('p1', 'Incoming Guard', 'member-b', 'member-a'), pick('k1', 1, 'Team B', 'member-b', 'member-a'),
        player('p2', 'Outgoing Forward With A Long Name', 'member-a', 'member-b', { toTaxi: true }), faab(12, 'member-a', 'member-b')],
    ...overrides,
})
const multi = trade({
    status: 'accepted', isMultiTeam: true, proposerMemberId: 'member-a', vetoWindowExpiresAt: '2026-12-26T12:00:00Z',
    participants: [
        { memberId: 'member-a', teamName: 'Team A', acceptedAt: '2026-12-25T10:00:00Z' },
        { memberId: 'member-b', teamName: 'Team B', acceptedAt: null },
        { memberId: 'member-c', teamName: 'Team C', acceptedAt: '2026-12-25T11:00:00Z' },
    ] as never,
    routedItems: [player('p1', 'Guard', 'member-b', 'member-a'), pick('k1', 2, 'Team C', 'member-c', 'member-b'), player('p3', 'Center', 'member-a', 'member-c')],
})
const card = (overrides: Record<string, unknown>) => ({ myMemberId: 'member-a', tab: 'offers', acting: false, onAccept: noop, onReject: noop, onVeto: noop,
    onWithdraw: noop, onAnalyze: noop, ...overrides }) as never
const listing = (asset: TradeBlockItem['asset'], memberId: string, note: string | null): TradeBlockItem => ({ id: `l-${memberId}`, memberId, teamName: 'Team A', updatedAt: '', note, asset, rosterLocation: 'active' } as TradeBlockItem)
const routed = (node: ReactNode) => <MemoryRouter>{node}</MemoryRouter>

const suite: ParitySuite<Module> = {
    before: async () => Object.assign({}, ...await Promise.all(files.map(file => loadBefore(`components/trades/${file}`)))) as Module,
    after: async () => Object.assign({}, ...await Promise.all([
        import('@/components/trades/MultiTeamTradeOverview'), import('@/components/trades/TradeCard'),
        import('@/components/trades/TradeDetailsPanel'), import('@/components/trades/TradeListRow'),
    ])) as Module,
    cases: [
        { name: 'overview', render: ({ MultiTeamTradeOverview }) => routed(<MultiTeamTradeOverview compact onRemoveItem={noop}
            participants={[{ memberId: 'member-a', label: 'You', statusLabel: 'Accepted', statusComplete: true }, { memberId: 'member-b', label: 'Team B', statusLabel: 'Waiting' }, { memberId: 'member-c', label: 'Team C' }]}
            items={[{ key: 'a', fromMemberId: 'member-b', toMemberId: 'member-a', label: 'Guard', player: { name: 'Guard', playerId: 'p1', team: 'BOS', positions: ['SG'] } },
                { key: 'b', fromMemberId: 'member-c', toMemberId: 'member-b', label: '', pick: pick('k1', 2, 'Team C', 'member-c', 'member-b') },
                { key: 'c', fromMemberId: 'member-a', toMemberId: 'member-b', label: '$12 FAAB', detail: 'Before waivers' }]} />) },
        { name: 'overview-columns', width: 700, render: ({ MultiTeamTradeOverview }) => routed(<MultiTeamTradeOverview columns
            participants={[{ memberId: 'member-a', label: 'You' }, { memberId: 'member-b', label: 'Team B' }]}
            items={[{ key: 'a', fromMemberId: 'member-b', toMemberId: 'member-a', label: '$5 FAAB' }]} />) },
        { name: 'card-respond', render: ({ TradeCard }) => routed(<TradeCard {...card({ trade: twoTeam(), onOpen: noop })} />) },
        { name: 'card-proposer-selected', render: ({ TradeCard }) => routed(<TradeCard {...card({ trade: twoTeam({ proposerMemberId: 'member-a', recipientMemberId: 'member-b' }), selected: true, acting: true })} />) },
        { name: 'card-history', render: ({ TradeCard }) => routed(<TradeCard {...card({ trade: twoTeam({ status: 'completed', notes: null }), tab: 'history', brief: true })} />) },
        { name: 'card-undo-shared', width: 300, render: ({ TradeCard }) => routed(<TradeCard {...card({ trade: multi, holdReady: true, onUndoAcceptance: noop, embedded: true })} />) },
        { name: 'card-review', render: ({ TradeCard }) => routed(<TradeCard {...card({ trade: twoTeam(), reviewMode: 'propose' })} />) },
        { name: 'details', width: 420, render: ({ TradeDetailsPanel }) => routed(<TradeDetailsPanel context={{ trade: twoTeam(), myMemberId: 'member-a', tab: 'offers' }}
            actions={{ acting: false, onAccept: noop, onReject: noop, onVeto: noop, onWithdraw: noop }} onAnalyze={noop} />) },
        { name: 'details-multi', width: 420, render: ({ TradeDetailsPanel }) => routed(<TradeDetailsPanel context={{ trade: { ...multi, completionFailureReason: 'Team B is over the roster limit.' }, myMemberId: 'member-a', tab: 'offers' }}
            actions={{ acting: true, onAccept: noop, onReject: noop, onVeto: noop, onWithdraw: noop }} onAnalyze={noop} showHeader={false} />) },
        { name: 'list-rows', render: ({ TradeSectionRow, TradeEmptyRow, TradeCardFrame }) => <View style={{ gap: 4 }}>
            <TradeSectionRow item={{ _type: 'header', label: 'Your offers' } as never} />
            <TradeSectionRow standalone item={{ _type: 'header', label: 'League offers' } as never} />
            <TradeEmptyRow item={{ _type: 'empty', message: 'No offers right now.' } as never} />
            <TradeCardFrame first last={false}><TradeEmptyRow item={{ _type: 'empty', message: 'First' } as never} /></TradeCardFrame>
            <TradeCardFrame first={false} last={false}><TradeEmptyRow item={{ _type: 'empty', message: 'Middle' } as never} /></TradeCardFrame>
            <TradeCardFrame first={false} last><TradeEmptyRow item={{ _type: 'empty', message: 'Last' } as never} /></TradeCardFrame>
        </View> },
        { name: 'block-rows', render: ({ TradeBlockListingRow, TradeBlockPlayerRow, TradeBlockPickRow }) => routed(<View>
            <TradeBlockListingRow item={{ _type: 'blockItem', item: listing({ kind: 'player', playerId: 'p', playerName: 'Listed Player', position: 'PF', nbaTeam: 'MIL' } as never, 'me', 'Want a first') }}
                myMemberId="me" blockBusyId={null} onRemove={noop} onSaveNote={save} />
            <TradeBlockListingRow item={{ _type: 'blockItem', item: listing(pick('k9', 1, 'Team C', 'x', 'y') as never, 'other', null) }}
                myMemberId="me" blockBusyId={null} onRemove={noop} onSaveNote={save} />
            <TradeBlockPlayerRow item={{ _type: 'blockPlayer', player: rosterPlayer() } as never} listed={false} busy={false} blockAvgMap={new Map([['player-a', 22.5]])} blockAvgStatsMap={new Map()} onList={noop} />
            <TradeBlockPlayerRow item={{ _type: 'blockPlayer', player: rosterPlayer({ is_on_taxi: true }) } as never} listed busy={false} blockAvgMap={new Map()} blockAvgStatsMap={new Map()} onList={noop} />
            <TradeBlockPickRow item={{ _type: 'blockPick', pick: pick('k2', 2, 'Team A', 'me', 'me') } as never} myTeamName="Team A" listed={false} busy onList={noop} />
        </View>) },
        { name: 'block-tiles', width: 700, render: ({ TradeBlockPlayerRow, TradeBlockPickRow }) => routed(<View style={{ flexDirection: 'row' }}>
            <TradeBlockPlayerRow tile item={{ _type: 'blockPlayer', player: rosterPlayer() } as never} listed={false} busy={false} blockAvgMap={new Map()} blockAvgStatsMap={new Map()} onList={noop} />
            <TradeBlockPickRow tile item={{ _type: 'blockPick', pick: pick('k3', 1, 'Team D', 'me', 'me') } as never} myTeamName="Team A" listed busy={false} onList={noop} />
        </View>) },
    ],
}

export default suite
