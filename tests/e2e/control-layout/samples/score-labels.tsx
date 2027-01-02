import { ScoreBreakdownSheet } from '@/components/ScoreBreakdownSheet'

const settings = {
    points: 1,
    rebounds: 1.25,
    assists: 1.5,
    steals: 3,
    blocks: 3,
    turnovers: -1,
    free_throws_made: 1,
    free_throws_attempted: -0.5,
    double_double: 3,
    triple_double: 5,
}

function side(id: string, displayName: string, triple: boolean) {
    return {
        player: {
            playerId: id,
            rosterPlayerId: `roster-${id}`,
            displayName,
            position: 'PG',
            eligiblePositions: ['PG'],
            nbaId: null,
            nbaTeam: null,
            injuryStatus: null,
        },
        stats: {
            points: triple ? 29 : 26,
            rebounds: 11,
            assists: triple ? 12 : 7,
            steals: 2,
            blocks: 1,
            turnovers: 3,
            threeMade: 2,
            fgMade: 10,
            fgAttempted: 19,
            ftMade: triple ? 7 : 4,
            ftAttempted: triple ? 10 : 6,
            fouls: 2,
            doubleDouble: true,
            tripleDouble: triple,
            minutesPlayed: 34,
            didNotPlay: false,
        },
    }
}

export default function ScoreLabels() {
    return (
        <ScoreBreakdownSheet
            visible
            slotType="PG"
            onClose={() => {}}
            settings={settings}
            mine={side('left', 'Jamie Lake', false)}
            theirs={side('right', 'Robin West', true)}
        />
    )
}
