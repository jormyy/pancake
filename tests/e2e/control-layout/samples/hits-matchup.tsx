import { useState } from 'react'
import { MatchupRow } from '@/components/MatchupRow'
import { usePageMetrics } from '@/components/ui/Page'
import { compactPlayerTextWidth, matchupPagePadding } from '@/lib/matchup-row-layout'
import { useWindowDimensions } from '@/lib/window-dimensions'
import fonts from '@/web/fonts.css?inline'

function player(displayName: string, nbaTeam: string) {
    return {
        playerId: nbaTeam,
        rosterPlayerId: `roster-${nbaTeam}`,
        displayName,
        nbaTeam,
        position: 'PG',
        eligiblePositions: ['PG'],
        nbaId: null,
        injuryStatus: 'Questionable',
    }
}

const teams = new Set(['TOR', 'OKC'])
const live = { status: 'InProgress', statusLabel: 'Q3 11:20' }

export default function Matchup() {
    const { width } = useWindowDimensions()
    const { padX } = usePageMetrics()
    const [shown, show] = useState(false)
    const [scores, openScore] = useState(0)
    // Mount after the browser has installed its offline team image response.
    if (!shown) return <button onClick={() => show(true)}>Show matchup</button>
    return (
        <div style={{ paddingInline: matchupPagePadding(width, padX) }}>
            <style>{fonts}</style>
            <MatchupRow
                compact
                compactTextWidth={compactPlayerTextWidth(width)}
                slotType="PG"
                slotIndex={0}
                myPlayer={player('Jamie Lake', 'TOR')}
                oppPlayer={player('Robin West', 'OKC')}
                playingTeams={teams}
                liveTeams={teams}
                liveStats={new Map()}
                scoringSettings={{}}
                teamMatchups={
                    new Map([
                        ['TOR', { ...live, opponent: 'OKC', isHome: false }],
                        ['OKC', { ...live, opponent: 'TOR', isHome: true }],
                    ])
                }
                onOpenPlayer={() => {}}
                onOpenDetails={() => openScore((n) => n + 1)}
            />
            <output>{scores}</output>
        </div>
    )
}
