import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { rosterPlayer } from '@/tests/helpers/fixtures'
import { storedDraftYear } from '@/lib/picks'
import type { DynastyTradeAnalysis } from '@pancake/core'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/trades/TradeNeedsCard') & typeof import('@/components/trades/TradePartnersCard')
    & typeof import('@/components/trades/TradeValueCard') & typeof import('@/components/trades/TradeAnalysisSummary')
    & typeof import('@/components/trades/TradeRosterPlanEditor')

const files = ['TradeNeedsCard', 'TradePartnersCard', 'TradeValueCard', 'TradeAnalysisSummary', 'TradeRosterPlanEditor'] as const
const noop = () => {}
const names: Record<string, string> = { me: 'E2E Team 1', b: 'E2E Team 2', c: 'A long third team name that truncates' }
const name = (id: string) => names[id] ?? id
const members = [{ id: 'b', team_name: 'E2E Team 2' }, { id: 'c', team_name: 'E2E Team 3' }, { id: 'd', team_name: null }] as never[]
const team = (memberId: string, sent: number, received: number, slot = 0) => ({ memberId, valuesSent: sent, valuesReceived: received, rosterSlotEffect: slot,
    impact: received - sent, shortTermPoints: 0, longTermValue: 0, packageEffect: 0, replacementEffect: 0 })
const asset = (kind: 'player' | 'pick', assetId: string, label: string, value: number, extra: object = {}) => ({
    kind, assetId, label, values: { overall: value, balanced: value }, components: { shortTermPoints: 3, longTermValue: value },
    ranges: { overall: { low: value * 0.8, high: value * 1.2 } }, confidence: 0.8, missingInputs: [], ...extra })
const analysis = (teams: ReturnType<typeof team>[]) => ({ strategy: 'overall', confidence: 0.8, sources: [], missingInputs: [], assumptions: [], teams, assets: [
    asset('player', 'player-a', 'Player A', 620),
    asset('pick', 'pick-1', '2028 Round 1 · E2E Team 2', 480, { seasonYear: storedDraftYear(2028), round: 1, originalTeamName: 'E2E Team 2', projectedSlot: 4 }),
    asset('player', 'player-b', 'A player with a very long display name', 150),
] }) as unknown as DynastyTradeAnalysis
const two = analysis([team('me', 480, 770), team('b', 770, 480, -31)])
const three = analysis([team('me', 480, 770), team('b', 500, 300), team('c', 290, 200)])
const roster = [rosterPlayer(), rosterPlayer({ id: 'roster-b', players: { ...rosterPlayer().players, id: 'player-b', display_name: 'Injured Player', injury_status: 'Out' } })]
const incoming = [{ kind: 'player', playerId: 'player-c', playerName: 'Rookie Incoming', position: 'SF', nbaTeam: 'BOS', fromMemberId: 'b', toMemberId: 'me', yearsExp: 0, careerGames: 4 }] as never[]
const plan = { dropPlayerIds: ['player-a'], irPlayerIds: [], taxiPlayerIds: [], rosterMoves: [] }
const routed = (node: ReactNode) => <MemoryRouter>{node}</MemoryRouter>

const suite: ParitySuite<Module> = {
    before: async () => Object.assign({}, ...await Promise.all(files.map(file => loadBefore(`components/trades/${file}`)))) as Module,
    after: async () => Object.assign({}, ...await Promise.all([
        import('@/components/trades/TradeNeedsCard'), import('@/components/trades/TradePartnersCard'), import('@/components/trades/TradeValueCard'),
        import('@/components/trades/TradeAnalysisSummary'), import('@/components/trades/TradeRosterPlanEditor'),
    ])) as Module,
    cases: [
        { name: 'needs', render: ({ TradeNeedsCard }) => <TradeNeedsCard incoming={2} awaitingVote={1} outgoing={1} proposeDisabled={false} onPropose={noop} /> },
        { name: 'needs-clear', render: ({ TradeNeedsCard }) => <TradeNeedsCard incoming={0} awaitingVote={0} outgoing={0} proposeDisabled onPropose={noop} /> },
        { name: 'partners-empty', render: ({ TradePartnersCard }) => <TradePartnersCard partnerIds={[]} members={members} editable canAdd loading={false} teamName={name} onAdd={noop} onRemove={noop} /> },
        { name: 'partners', render: ({ TradePartnersCard }) => <TradePartnersCard partnerIds={['b', 'c']} members={members} editable canAdd={false} loading={false} teamName={name} onAdd={noop} onRemove={noop} /> },
        { name: 'partners-locked', render: ({ TradePartnersCard }) => <TradePartnersCard partnerIds={['b']} members={members} editable={false} canAdd loading={false} teamName={name} onAdd={noop} onRemove={noop} /> },
        { name: 'value-two', render: ({ TradeValueCard }) => <TradeValueCard analysis={two} loading={false} empty={false} myMemberId="me" participantIds={['me', 'b']} participantName={name} onToggleDetails={noop} /> },
        { name: 'value-two-open-updating', render: ({ TradeValueCard }) => <TradeValueCard analysis={two} loading={false} updating detailsOpen empty={false} myMemberId="me" participantIds={['b', 'me']} participantName={name} onToggleDetails={noop} /> },
        { name: 'value-three', render: ({ TradeValueCard }) => <TradeValueCard analysis={three} loading={false} empty={false} myMemberId="me" participantIds={['me', 'b', 'c']} participantName={name} /> },
        { name: 'value-offline', render: ({ TradeValueCard }) => <TradeValueCard analysis={null} offline loading={false} empty={false} myMemberId="me" participantIds={[]} participantName={name} /> },
        { name: 'value-error', width: 200, render: ({ TradeValueCard }) => <TradeValueCard analysis={null} loading={false} error="x" empty={false} myMemberId="me" participantIds={[]} participantName={name} onRetry={noop} /> },
        { name: 'value-empty', render: ({ TradeValueCard }) => <TradeValueCard analysis={null} loading={false} empty myMemberId="me" participantIds={[]} participantName={name} /> },
        { name: 'value-loading', render: ({ TradeValueCard }) => <TradeValueCard analysis={null} loading empty={false} myMemberId="me" participantIds={[]} participantName={name} /> },
        { name: 'analysis-loading', render: ({ TradeAnalysisSummary }) => <TradeAnalysisSummary analysis={null} loading participantName={name} /> },
        { name: 'analysis', render: ({ TradeAnalysisSummary }) => routed(<TradeAnalysisSummary analysis={two} players={roster} participantName={name} />) },
        { name: 'analysis-flush', render: ({ TradeAnalysisSummary }) => routed(<TradeAnalysisSummary analysis={three} inset={false} participantName={name} />) },
        { name: 'roster-plan', width: 420, render: ({ TradeRosterPlanEditor }) => routed(<TradeRosterPlanEditor incoming={incoming} roster={roster} value={plan} onChange={noop} allowIR allowTaxi />) },
        { name: 'roster-plan-disabled', render: ({ TradeRosterPlanEditor }) => routed(<TradeRosterPlanEditor incoming={[]} roster={roster} value={{ ...plan, dropPlayerIds: [] }} onChange={noop} disabled />) },
    ],
}

export default suite
