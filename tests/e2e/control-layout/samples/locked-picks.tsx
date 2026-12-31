import { useState } from 'react'
import { PicksBankList } from '@/components/league/LeaguePicksBank'
import type { AssetLock } from '@/lib/locked-assets'
import { storedDraftYear } from '@/lib/picks'

const team = 'The Extraordinarily Unstoppable Pancakes'
const picks = [1, 2].flatMap((round) =>
    [{ projectedSlot: 4 }, { draftSlot: 12 }, {}].map((slot, index) => ({
        ...slot,
        id: `${round}-${index}`,
        seasonYear: storedDraftYear(2027),
        round,
        isUsed: false,
        originalOwnerMemberId: 'me',
        currentOwnerMemberId: 'me',
        originalTeamName: team,
        currentTeamName: team,
    })),
)
// One pick of each label: projected, not yet placed, and set.
const locks: AssetLock[] = ['1-0', '1-2', '2-1'].map((assetId) => ({
    assetKind: 'pick',
    assetId,
    sourceKind: 'trade',
    sourceId: 'pending',
    reason: 'Pending trade',
}))

export default function LockedPicks() {
    const [locked, lock] = useState(false)
    return (
        <>
            <button type="button" onClick={() => lock(!locked)}>
                Change trade
            </button>
            <PicksBankList picks={picks} locks={locked ? locks : []} myMemberId="me" />
        </>
    )
}
