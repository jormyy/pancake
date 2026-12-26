import { MemoryRouter } from 'react-router'
import { rosterPlayer, trade } from '@/tests/helpers/fixtures'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/IRResolutionModal') & typeof import('@/components/IRSwapModal')
    & typeof import('@/components/ActivationOverflowModal') & typeof import('@/components/DropPlayerPickerModal')
    & typeof import('@/components/trades/TradeLegalityScreen') & typeof import('@/components/ui/ModalScreen')

const files = ['components/IRResolutionModal', 'components/IRSwapModal', 'components/ActivationOverflowModal', 'components/DropPlayerPickerModal',
    'components/trades/TradeLegalityScreen', 'components/ui/ModalScreen'] as const
const noop = () => {}
const done = async () => {}
const phone = { width: 390, height: 900 }
const player = (id: string, name: string, extra: object = {}, playerExtra: object = {}) => rosterPlayer({ id, ...extra, players: { ...rosterPlayer().players, id: `p-${id}`, display_name: name, ...playerExtra } })
const active = [player('a', 'Active Amy'), player('b', 'Hurt Hank', {}, { injury_status: 'Out' }), player('c', 'A player with a very long display name')]
const reserves = [player('r', 'Healthy Reggie', { is_on_ir: true }), player('t', 'Taxi Tim', { is_on_taxi: true })]
const lineupPlayer = (id: string, name: string, injuryStatus: string | null = null) => ({ rosterPlayerId: id, playerId: `p-${id}`, displayName: name, position: 'PG',
    eligiblePositions: ['PG'], nbaTeam: 'BOS', injuryStatus, nbaId: null })
const lineup = { starters: [{ player: lineupPlayer('a', 'Active Amy') }, { player: null }], bench: [lineupPlayer('b', 'Hurt Hank', 'Out')], ir: [lineupPlayer('r', 'Healthy Reggie')], taxi: [] } as never
const preview = (legal: boolean) => ({ memberId: 'member-a', teamName: 'Team A', limits: { active: 1, ir: 0, taxi: 0 }, roster: [], drops: [], moves: [], legal,
    error: legal ? null : 'Full', reasons: legal ? [] : [{ memberId: 'member-a', teamName: 'Team A', rule: 'active_slots', message: 'Full', suggestedMoves: [] }] }) as never
const legality = (overrides: Record<string, unknown>) => ({ trade: trade(), memberId: 'member-a', teams: [preview(false)], loading: false, saving: false, error: null,
    onRetry: noop, onClose: noop, onSubmit: noop, mode: 'accept' as const,
    editor: { incoming: [], roster: [], value: { taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: [] }, onChange: noop }, ...overrides }) as never

const suite: ParitySuite<Module> = {
    before: async () => Object.assign({}, ...await Promise.all(files.map(file => loadBefore(file)))) as Module,
    after: async () => Object.assign({}, ...await Promise.all([
        import('@/components/IRResolutionModal'), import('@/components/IRSwapModal'), import('@/components/ActivationOverflowModal'),
        import('@/components/DropPlayerPickerModal'), import('@/components/trades/TradeLegalityScreen'), import('@/components/ui/ModalScreen'),
    ])) as Module,
    cases: [
        { name: 'ir-resolution', portal: phone, render: ({ IRResolutionModal }) => <IRResolutionModal visible ineligibleIR={reserves} activeRoster={active} rosterSize={2}
            pendingPlayerName="New Guy" irAvailable serverMessage="Your roster changed." onRefresh={noop} onActivate={done} onDropAndActivate={done}
            onSwapWithInjured={done} onDrop={done} onMoveToIR={done} onCancel={noop} /> },
        { name: 'ir-swap', portal: phone, render: ({ IRSwapModal }) => <IRSwapModal injuredPlayer={active[1]} irPlayers={reserves} irSlots={2} saving={false} onSwap={noop} onCancel={noop} /> },
        { name: 'activation-overflow', portal: phone, render: ({ ActivationOverflowModal }) => <ActivationOverflowModal pending={{ rosterPlayerId: 'r', source: 'ir' }}
            myLineup={lineup} saving={false} irSlots={2} rosterSize={2} reserveName="Healthy Reggie" onDrop={noop} onMoveToIR={noop} onCancel={noop} /> },
        { name: 'drop-picker', portal: phone, render: ({ DropPlayerPickerModal }) => <DropPlayerPickerModal visible title="Add a player" roster={[...active, ...reserves]}
            dropping={null} onDrop={noop} onAdd={noop} onAddToTaxi={noop} irMoveCandidates={[active[1]]} onMoveToIR={noop} onCancel={noop}
            destinations={() => ({ active: true, ir: true, taxi: true })} /> },
        { name: 'legality-invalid', portal: phone, render: ({ TradeLegalityScreen }) => <MemoryRouter><TradeLegalityScreen {...legality({})} /></MemoryRouter> },
        { name: 'legality-valid', portal: { width: 1024, height: 900 }, render: ({ TradeLegalityScreen }) => <MemoryRouter><TradeLegalityScreen {...legality({ teams: [preview(true)], mode: 'propose' })} /></MemoryRouter> },
        { name: 'legality-blocked', portal: phone, render: ({ TradeLegalityScreen }) => <MemoryRouter><TradeLegalityScreen {...legality({ sendBlock: 'unavailable', saving: true, error: 'Could not check.' })} /></MemoryRouter> },
        { name: 'modal-screen', portal: phone, render: ({ ModalScreen }) => <MemoryRouter><ModalScreen title="Timeline" onBack={noop}><p>Body</p></ModalScreen></MemoryRouter> },
    ],
}

export default suite
