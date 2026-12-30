import { useEffect, useState } from 'react'
import { useLeagueDay } from '@/hooks/use-league-day'
import { useScope, type Scope } from '@/hooks/use-scope'
import { hasCurrentChampion, isTradingClosed } from '@/lib/league'
import { deferLeagueRefresh, leagueResourceAffects, listenForLeagueChanges } from '@/lib/league-changes'
import { onLifecycle } from '@/lib/lifecycle'
import type { LeagueInfo } from '@/types/app'

export function useTradeWindow(league: LeagueInfo | null | undefined, memberId?: string) {
    const easternDay = useLeagueDay('America/New_York')
    const leagueId = memberId && league?.status === 'playoffs' && league.trade_deadline ? league.id : null
    const scope = useScope(leagueId, memberId, league?.trade_deadline, easternDay)
    const [championScope, setChampionScope] = useState<Scope | null>(null)
    useEffect(() => {
        if (!leagueId) return
        const queue = deferLeagueRefresh(async () => {
            const ticket = scope.latest()
            try {
                const confirmed = await hasCurrentChampion(leagueId)
                ticket.commit(() => setChampionScope(confirmed ? scope : null))
            } catch {
                ticket.commit(() => setChampionScope(null))
                return false
            }
        })
        const refresh = () => { scope.supersede(); queue.trigger() }
        const stop = listenForLeagueChanges(leagueId, change => {
            if (leagueResourceAffects(change, ['season'])) {
                setChampionScope(null)
                refresh()
            } else if (change.topic === 'score') refresh()
        })
        const stopLifecycle = onLifecycle(['focus', 'visible', 'online'], refresh)
        refresh()
        return () => { scope.supersede(); stop(); stopLifecycle(); queue.cancel() }
    }, [scope, leagueId])

    // The same exception lifts both the lock and the cap on a new offer's expiry.
    const effective = league && championScope === scope ? { ...league, trade_deadline: null } : league
    return { tradingClosed: isTradingClosed(effective, easternDay), tradeDeadline: effective?.trade_deadline }
}
