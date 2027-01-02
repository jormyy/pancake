import { useState } from 'react'
import { DraftTimerControl } from '@/components/league/DraftChips'
import { RookiePickRow } from '@/components/league/draft-room/RookiePickRow'

const pick = {
    overallPick: 36,
    round: 3,
    pickInRound: 12,
    memberId: 'bay',
    teamName: 'The Extraordinarily Unstoppable Pancakes',
    originalMemberId: 'pine',
    originalTeamName: 'Pine Ridge Rebounders',
    pickedAt: '2026-06-27T19:04:00Z',
    skippedAt: null,
    skipReason: null,
    timerExpiresAt: null,
    player: {
        id: 'rookie',
        displayName: 'Terrence Goldfarb',
        nbaTeam: 'DEN',
        position: 'C',
        nbaId: null,
    },
}

export default function Draft() {
    const [seconds, select] = useState(300)
    return (
        <>
            <DraftTimerControl
                rookie
                compact
                groupLabel="Rookie draft timer"
                selectedValue={seconds}
                onSelect={select}
            />
            <RookiePickRow item={pick} nextPick={null} />
        </>
    )
}
