import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/player/PlayerHeader')

const player = {
    display_name: 'E2E Player008', nba_team: 'MIA', position: 'PG', eligible_positions: ['PG'], jersey_number: null, injury_status: null,
    dynasty_rank: null, headshot_url: null, nba_id: null, years_exp: 0,
}
const action = { label: 'Lineup', onPress: () => {}, disabled: false, busy: false }

const suite: ParitySuite<Module> = {
    before: () => loadBefore<Module>('components/player/PlayerHeader'),
    after: () => import('@/components/player/PlayerHeader'),
    cases: [
        { name: 'compact', render: ({ PlayerHeader }) => <PlayerHeader player={player} rosterStatus={{ status: 'mine', rosterPlayerId: 'r' }} leagueActive compact padX={12}
            action={action} onDrop={() => {}} onToggleSave={() => {}} /> },
        { name: 'standard', width: 700, render: ({ PlayerHeader }) => <PlayerHeader player={{ ...player, injury_status: 'Out' }} rosterStatus={{ status: 'free_agent' }} leagueActive padX={16}
            action={{ ...action, label: 'Add' }} onToggleSave={() => {}} saved /> },
        { name: 'compact-wrapped', width: 390, render: ({ PlayerHeader }) => <PlayerHeader player={player} rosterStatus={{ status: 'mine', rosterPlayerId: 'r' }} leagueActive compact padX={12}
            backControl={<div style={{ width: 44, height: 44, background: '#e8dccb', borderRadius: 8 }} />} action={action} onDrop={() => {}} onToggleSave={() => {}} /> },
        { name: 'loading', render: ({ PlayerHeader }) => <PlayerHeader player={player} rosterStatus={null} leagueActive compact /> },
    ],
}

export default suite
