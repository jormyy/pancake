import { useCallback, useEffect, useState } from 'react'
import { useScope, type Scope } from '@/hooks/use-scope'
import { deferLeagueRefresh, listenForLeagueChanges } from '@/lib/league-changes'
import { getOfferState, type OfferState } from '@/lib/trades'

type LeagueChange = Parameters<Parameters<typeof listenForLeagueChanges>[1]>[0]

// A transaction that also writes other tables arrives as one 'batch' change that lists its topics in its scope.
function tradesChanged(change: LeagueChange): boolean {
    return change.topic === 'catchup' || change.topic === 'version' && (!change.changes || change.changes.some(item =>
        item.topic === 'trade' || item.topic === 'catchup' || Array.isArray(item.scope?.topics) && item.scope.topics.includes('trade')))
}

/** Whether the offer a counter or an edit answers can still be answered, and the offer that replaced it. */
export function useSourceOffer({ tradeId, leagueId, owner, online }: {
    tradeId: string | null
    leagueId: string
    owner: string | null
    online: boolean
}) {
    const scope = useScope(owner, leagueId, tradeId)
    const [seen, setSeen] = useState<{ scope: Scope; offer: OfferState } | null>(null)
    const check = useCallback(async () => {
        if (!tradeId || !owner) return
        const ticket = scope.latest()
        try {
            const offer = await getOfferState(tradeId)
            ticket.commit(() => setSeen({ scope, offer }))
        } catch {
            // The last confirmed state stands, and the server still refuses an offer that closed meanwhile.
            return ticket.live() ? false : undefined
        }
    }, [scope, tradeId, owner])
    useEffect(() => {
        if (!tradeId || !owner || !leagueId || !online) return
        const queue = deferLeagueRefresh(check)
        const stop = listenForLeagueChanges(leagueId, change => { if (tradesChanged(change)) queue.trigger() })
        void check()
        return () => { stop(); queue.cancel() }
    }, [check, tradeId, owner, leagueId, online])
    const offer = seen?.scope === scope ? seen.offer : null
    return {
        check,
        closed: offer !== null && offer.status !== 'pending',
        replacedBy: offer?.status === 'edited' ? offer.replacedByTradeId : null,
    }
}
