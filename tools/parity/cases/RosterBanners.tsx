import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/roster/RosterHoldWarning') & typeof import('@/components/roster/RosterTrimBanner')

const conflict = (tradeId: string, canWithdraw: boolean) => ({ tradeId, canWithdraw, partnerTeamNames: ['Team B'], message: 'Accepting this pickup would put you over the roster limit while your accepted trade is pending.' })
const player = (id: string, name: string, injury: string | null = null, onIr = false) => ({
    id, is_on_ir: onIr, is_on_taxi: false, acquired_via: 'draft',
    players: { id, display_name: name, nba_id: null, nba_team: 'ATL', position: 'PG', eligible_positions: ['PG', 'SG'], injury_status: injury, birthdate: null, years_exp: 3, career_regular_season_games: 200 },
}) as never
const noop = () => {}

const suite: ParitySuite<Module> = {
    before: async () => ({
        ...await loadBefore<typeof import('@/components/roster/RosterHoldWarning')>('components/roster/RosterHoldWarning'),
        ...await loadBefore<typeof import('@/components/roster/RosterTrimBanner')>('components/roster/RosterTrimBanner'),
    }),
    after: async () => ({ ...await import('@/components/roster/RosterHoldWarning'), ...await import('@/components/roster/RosterTrimBanner') }),
    cases: [
        { name: 'hold-warning', render: ({ RosterHoldWarning }) => <RosterHoldWarning conflicts={[conflict('a', true), conflict('b', false)]} onPickDrop={noop} onUndoAcceptance={noop} notice="Pickup saved." /> },
        { name: 'hold-notice-only', render: ({ RosterHoldWarning }) => <RosterHoldWarning conflicts={[]} notice="Trade undone." /> },
        { name: 'trim-banner', render: ({ RosterTrimBanner }) => <RosterTrimBanner excess={2} irAvailable busyId={null} onDrop={noop} onMoveToIR={noop}
            players={[player('1', 'E2E Player001', 'Out'), player('2', 'E2E Player002'), player('3', 'E2E Player003'), player('4', 'E2E Player004')]} /> },
        { name: 'trim-banner-busy', render: ({ RosterTrimBanner }) => <RosterTrimBanner excess={1} irAvailable={false} busyId="1" onDrop={noop} onMoveToIR={noop}
            players={[player('1', 'E2E Player001')]} /> },
    ],
}

export default suite
