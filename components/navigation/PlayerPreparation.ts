import { useEffect, useRef } from 'react'
import { useLeagueContext } from '@/contexts/league-context'
import { useAuth } from '@/hooks/use-auth'
import { cachedScreenView, invalidateScreenView, readScreenView, screenReadPending, type ScreenScope } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { listenForMemberClaimsChanges, markPickupViewFreshForClaims, memberLocalClaimsRevision } from '@/lib/claim-updates'
import { deferredPlayerDetail } from '@/lib/deferred-screens'
import { readsAllowed } from '@/lib/lifecycle'
import { onPreparePlayer } from '@/lib/prepare-player'
import { sessionOwner } from '@/lib/session-cache-registry'
import { currentSeasonYear } from '@/lib/shared/season'

/** Prepares player pages in the current league. The page joins the read started here instead of sending its own. */
export function PlayerPreparation() {
    const { user } = useAuth()
    const { current, currentLeague, membershipValidated } = useLeagueContext()
    const accountId = membershipValidated ? user?.id : undefined
    const memberId = current?.id
    const leagueId = currentLeague?.id
    // Outlives a membership check, so a claim still reaches the reads sent before it.
    const readingRef = useRef(new Set<ScreenScope>())
    useEffect(() => {
        const reading = readingRef.current
        const stopPreparing = onPreparePlayer(playerId => {
            if (!readsAllowed()) return
            void deferredPlayerDetail.preload().catch(() => undefined)
            if (!leagueId || !memberId || !accountId || accountId !== sessionOwner()) return
            const scope = screenScope('player', leagueId, memberId, { playerId, seasonYear: currentSeasonYear(), section: 'overview' }, accountId)
            // A read already under way may have begun before a claim, so only one started here can be vouched for.
            if (cachedScreenView(scope) || screenReadPending(scope)) return
            const claims = memberLocalClaimsRevision(memberId)
            reading.add(scope)
            void readScreenView<object>(scope).then(view => {
                if (memberLocalClaimsRevision(memberId) === claims) markPickupViewFreshForClaims(view, memberId, claims)
            }).catch(() => undefined).finally(() => reading.delete(scope))
        })
        // A page that joins one of these reads cannot tell it began before a claim, and would offer Claim again.
        const stopClaims = memberId ? listenForMemberClaimsChanges(memberId, () => reading.forEach(invalidateScreenView)) : undefined
        return () => { stopPreparing(); stopClaims?.() }
    }, [accountId, leagueId, memberId])
    return null
}
