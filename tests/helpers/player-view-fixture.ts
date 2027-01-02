import React from 'react'
import { act, render as mount, type RenderResult } from '@testing-library/react'
import { settleBackground } from './frames'
import { afterEach } from 'vitest'
import { usePlayerScreenData } from '@/hooks/use-player-screen-data'
import { seasonLine } from '@/tests/components/player/season-fixtures'
import { currentSeasonYear } from '@/lib/shared/season'

export function playerPayload(playerId = 'player', count = 1, points = 22) {
    return { context: { version: '1' }, player: { id: playerId, display_name: playerId, nba_team: 'LAL' }, availableSeasons: [currentSeasonYear(), currentSeasonYear() - 1], averages: null, avgFantasyPoints: null, lines: Array.from({ length: count }, (_, index) => seasonLine({ id: `stat-${index}`, points, nba_games: { ...seasonLine().nba_games, id: `game-${index}` } })), nextProjection: { player_id: playerId, projection_fantasy_points: points }, transactions: [], scoringSettings: { points: 1 } }
}
/** What the server sends for one section. The game log is a section of its own and never comes with the overview. */
export function playerReply(section: unknown, view = playerPayload()) {
    const { lines, ...overview } = view
    return section === 'games' ? { context: view.context, lines } : overview
}
export function playerHarness() {
    let latest!: ReturnType<typeof usePlayerScreenData>, screen: RenderResult | undefined
    const frames: ReturnType<typeof usePlayerScreenData>[] = []
    const Probe = ({ player = 'player', member = 'member', authorized = true }: { player?: string; member?: string; authorized?: boolean }) => { latest = usePlayerScreenData(player, 'league', { ownerKey: JSON.stringify(['account', member]), authorized }); frames.push(latest); return null }
    const render = async (props = {}) => { await act(async () => { if (screen) screen.rerender(React.createElement(Probe, props)); else screen = mount(React.createElement(Probe, props)) }); await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)) }); await settleBackground() }
    afterEach(async () => { await act(async () => screen?.unmount()); screen = undefined; frames.length = 0 })
    return { get latest() { return latest }, frames, render }
}
