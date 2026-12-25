import { View } from 'react-native'
import { playerRow } from '@/tests/helpers/fixtures'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/PlayerSearchItem')

const noop = () => {}
const player = (id: string, name: string, extra: object = {}) => playerRow({ id, display_name: name, avg_fantasy_points: 31.4, avg_minutes_played: 29.5,
    avg_points: 18.2, avg_rebounds: 6.1, avg_assists: 4.4, avg_steals: 1.2, avg_blocks: 0.8, avg_three_pointers_made: 2.1, avg_turnovers: 2.3, games_played: 41, ...extra } as never)
const owned = new Map([['mine', { memberId: 'me', teamName: 'E2E Team 1' }], ['theirs', { memberId: 'b', teamName: 'A long other team name' }]]) as never
// main's only caller turned the compact stat list off; the option is gone now.
const base = { currentMemberId: 'me', ownedMap: owned, waiverIds: new Set(['wv']), waiverClearsAt: '2026-12-27T08:00:00Z', isAdding: false, animate: false, showCompactStats: false, onAdd: noop, onPress: noop, onToggleSave: noop }
const rows = (Item: Module['PlayerSearchItem'], showStats: boolean) => <View>
    <Item {...base} item={player('fa', 'Free Agent Player')} showStats={showStats} />
    <Item {...base} item={player('wv', 'Waiver Wire Player', { playing_now: true })} showStats={showStats} saved />
    <Item {...base} item={player('mine', 'My Rostered Player With A Long Name')} showStats={showStats} />
    <Item {...base} item={player('theirs', 'Their Player')} showStats={showStats} saveDisabled />
    <Item {...base} item={player('blocked', 'Blocked Pickup')} showStats={showStats} addBlockedReason="Weekly add limit reached" claimPending />
</View>

const suite: ParitySuite<Module> = {
    before: () => loadBefore<Module>('components/PlayerSearchItem'),
    after: () => import('@/components/PlayerSearchItem'),
    cases: [
        { name: 'compact', render: ({ PlayerSearchItem }) => rows(PlayerSearchItem, false) },
        { name: 'compact-window', render: ({ PlayerSearchItem }) => <PlayerSearchItem {...base} item={player('fa', 'Free Agent Player', { games_played: 0 })} statMode="window" /> },
        { name: 'table', width: 1180, render: ({ PlayerSearchItem }) => rows(PlayerSearchItem, true) },
    ],
}

export default suite
