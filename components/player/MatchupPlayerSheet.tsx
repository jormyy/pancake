import { useEffect, useState } from 'react'
import { PlayerPreviewSheet } from '@/components/player/PlayerPreviewSheet'
import { useScope } from '@/hooks/use-scope'
import type { HomeView } from '@/lib/cache/view-types'
import type { LineupPlayer } from '@/lib/lineup'
import { getRosterStatsMaps, type RosterStatsMaps } from '@/lib/roster-stats'

export function MatchupPlayerSheet({ player, lineups = [], leagueId, onOpenPage, onClose }: {
    player: LineupPlayer | null
    /** The lineups on the page. Their averages are read together, so the next player's are already here. */
    lineups?: readonly HomeView['myLineup'][]
    leagueId: string | null | undefined
    onOpenPage: (player: LineupPlayer) => void
    onClose: () => void
}) {
    const playerId = player?.playerId ?? null
    const playerIds = playerId ? [playerId, ...lineups.flatMap(lineup => lineup ? [
        ...lineup.starters.flatMap(slot => slot.player ?? []), ...lineup.bench, ...lineup.ir, ...lineup.taxi,
    ].map(row => row.playerId) : [])].join() : ''
    const [read, setRead] = useState<{ playerId: string; maps: RosterStatsMaps | null } | null>(null)
    const [attempt, setAttempt] = useState(0)
    const scope = useScope(playerId, leagueId)

    useEffect(() => {
        if (!playerId || !leagueId) return
        const ticket = scope.latest()
        getRosterStatsMaps(playerIds.split(','), leagueId).then(
            maps => { ticket.commit(() => setRead({ playerId, maps })) },
            () => { ticket.commit(() => setRead({ playerId, maps: null })) },
        )
        return () => setRead(null)
    }, [playerId, playerIds, leagueId, scope, attempt])

    const current = read?.playerId === playerId ? read : null
    const maps = current?.maps
    return (
        <PlayerPreviewSheet
            player={player ? {
                name: player.displayName, nbaId: player.nbaId, team: player.nbaTeam,
                positions: player.eligiblePositions.length ? player.eligiblePositions : player.position ? [player.position] : [],
                yearsExp: player.yearsExp, careerGames: player.careerGames, injuryStatus: player.injuryStatus,
            } : null}
            avgFpts={playerId ? maps?.avgMap.get(playerId) : undefined}
            stats={playerId ? maps?.avgStatsMap.get(playerId) : undefined}
            averages={maps ? 'ready' : current ? 'failed' : 'loading'}
            onRetryAverages={() => setAttempt(value => value + 1)}
            actions={player ? [{
                key: 'page',
                label: 'Player page',
                icon: 'person',
                'aria-label': `View ${player.displayName} player page`,
                onClick: () => { onClose(); onOpenPage(player) },
            }] : []}
            onClose={onClose}
        />
    )
}
