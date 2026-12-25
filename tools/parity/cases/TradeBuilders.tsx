import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { rosterPlayer } from '@/tests/helpers/fixtures'
import { storedDraftYear } from '@/lib/picks'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/trades/TradeAssetColumn') & typeof import('@/components/trades/ParticipantTradePanel')
    & typeof import('@/components/trades/MultiTeamTradeBuilder')

const files = ['TradeAssetColumn', 'ParticipantTradePanel', 'MultiTeamTradeBuilder'] as const
const noop = () => {}
const pick = (pickId: string, round: number, original: string) => ({ kind: 'pick' as const, pickId, seasonYear: storedDraftYear(2028), round, originalTeamName: original })
const roster = [
    rosterPlayer(),
    rosterPlayer({ id: 'roster-b', players: { ...rosterPlayer().players, id: 'player-b', display_name: 'A player with a very long display name', injury_status: 'Out' } }),
    rosterPlayer({ id: 'roster-c', is_on_taxi: true, players: { ...rosterPlayer().players, id: 'player-c', display_name: 'Taxi Rookie', years_exp: 0 } }),
]
const picks = [pick('k1', 1, 'Team A'), pick('k2', 2, 'A long original team name for a pick')]
const avgMap = new Map([['player-a', 31.4], ['player-b', 12]])
const avgStatsMap = new Map([['player-a', { avg_minutes_played: 29.5 }]])
const column = (overrides: Record<string, unknown>) => ({ roster, picks, avgMap, avgStatsMap, selectedPlayerIds: new Set(['player-b']), selectedPickIds: new Set(['k2']),
    blockedPlayerIds: new Set(['player-c']), onTogglePlayer: noop, onTogglePick: noop, emptyText: 'No tradeable active players.', testIdPrefix: 'x', ...overrides }) as never
const participant = (memberId: string, overrides: Record<string, unknown> = {}) => ({
    memberId, destinationIds: ['b'], defaultDestinationId: 'b', roster, picks, unavailablePicks: [pick('gone', 3, 'Team Z')],
    selectedPlayerIds: new Set(['player-a', 'missing-player']), selectedPickIds: new Set(['k1', 'gone']),
    playerDestinationIds: { 'player-a': 'b' }, pickDestinationIds: { k1: 'b' }, faabInputs: { b: '12' }, ...overrides,
})
const names: Record<string, string> = { a: 'Team A', b: 'Team B', c: 'Team C' }
const panel = (overrides: Record<string, unknown>) => ({ participant: participant('a'), myMemberId: 'a', faabEnabled: true, avgMap, avgStatsMap,
    assetLabels: new Map([['player:missing-player', 'Traded Away Player']]), participantName: (id: string) => names[id] ?? id,
    onTogglePlayer: noop, onTogglePick: noop, blockedPlayerIds: new Set<string>(), blockedPickIds: new Set<string>(),
    onPlayerDestinationChange: noop, onPickDestinationChange: noop, onFaabChange: noop, ...overrides }) as never
const builder = (overrides: Record<string, unknown>) => ({
    participants: [participant('a', { destinationIds: ['b', 'c'], unavailablePicks: [], selectedPlayerIds: new Set(['player-a']), selectedPickIds: new Set<string>(), faabInputs: { b: 'x9' } }),
        participant('b', { destinationIds: ['a', 'c'], roster: [], picks: [pick('k5', 1, 'Team B')], unavailablePicks: [], selectedPlayerIds: new Set<string>(), selectedPickIds: new Set(['k5']), pickDestinationIds: { k5: 'a' }, faabInputs: {} }),
        participant('c', { destinationIds: ['a', 'b'], roster: [], picks: [], unavailablePicks: [], selectedPlayerIds: new Set<string>(), selectedPickIds: new Set<string>(), faabInputs: {} })],
    items: [{ kind: 'player', playerId: 'player-a', fromMemberId: 'a', toMemberId: 'b' }, { kind: 'pick', pickId: 'k5', fromMemberId: 'b', toMemberId: 'a' }],
    myMemberId: 'a', faabEnabled: true, notes: 'Open to swapping the pick for a second.', notesError: null, expirationDays: '3', expirationError: null,
    rosterError: null, rosterLoading: false, avgMap, avgStatsMap, participantName: (id: string) => names[id] ?? id, onRetry: noop, onTogglePlayer: noop,
    onTogglePick: noop, onRemoveAsset: noop, onPlayerDestinationChange: noop, onPickDestinationChange: noop, onFaabChange: noop, onNotesChange: noop,
    onExpirationDaysChange: noop, ...overrides }) as never
const routed = (node: ReactNode) => <MemoryRouter>{node}</MemoryRouter>

const suite: ParitySuite<Module> = {
    before: async () => Object.assign({}, ...await Promise.all(files.map(file => loadBefore(`components/trades/${file}`)))) as Module,
    after: async () => Object.assign({}, ...await Promise.all([
        import('@/components/trades/TradeAssetColumn'), import('@/components/trades/ParticipantTradePanel'), import('@/components/trades/MultiTeamTradeBuilder'),
    ])) as Module,
    cases: [
        { name: 'asset-column', render: ({ TradeAssetColumn }) => routed(<TradeAssetColumn {...column({})} />) },
        { name: 'asset-column-empty', render: ({ TradeAssetColumn }) => routed(<TradeAssetColumn {...column({ roster: [], picks: [] })} />) },
        { name: 'participant-panel', render: ({ ParticipantTradePanel }) => routed(<ParticipantTradePanel {...panel({})} />) },
        { name: 'participant-routes', render: ({ ParticipantTradePanel }) => routed(<ParticipantTradePanel {...panel({ participant: participant('b', { destinationIds: ['a', 'c'], faabInputs: { a: '9999999' } }), faabEnabled: true })} />) },
        { name: 'participant-no-faab', render: ({ ParticipantTradePanel }) => routed(<ParticipantTradePanel {...panel({ faabEnabled: false, participant: participant('a', { selectedPlayerIds: new Set<string>(), selectedPickIds: new Set<string>() }) })} />) },
        { name: 'builder', width: 420, render: ({ MultiTeamTradeBuilder }) => routed(<MultiTeamTradeBuilder {...builder({})} />) },
        { name: 'builder-errors', width: 420, render: ({ MultiTeamTradeBuilder }) => routed(<MultiTeamTradeBuilder {...builder({ notesError: 'Notes must contain at most 2000 UTF-8 bytes.', expirationError: 'Choose 1 to 30 days.' })} />) },
        { name: 'builder-review', width: 420, render: ({ MultiTeamTradeBuilder }) => routed(<MultiTeamTradeBuilder {...builder({ reviewOnly: true })} />) },
        { name: 'builder-roster-error', render: ({ MultiTeamTradeBuilder }) => routed(<MultiTeamTradeBuilder {...builder({ rosterError: 'x' })} />) },
    ],
}

export default suite
