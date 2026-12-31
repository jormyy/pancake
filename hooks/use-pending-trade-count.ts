import { useSyncExternalStore } from 'react'
import { useLeagueContext } from '@/contexts/league-context'
import { useOfferClock } from '@/hooks/use-offer-clock'
import { useAuth } from '@/hooks/use-auth'
import { latestScreenContext, subscribeScreenContext } from '@/lib/cache/screen-cache'

export function usePendingTradeCount(): number {
    const { current, currentLeague } = useLeagueContext()
    const { user } = useAuth()
    const context = useSyncExternalStore(subscribeScreenContext,
        () => user && currentLeague ? latestScreenContext(user.id, currentLeague.id) : undefined, () => undefined)
    const inbox = context?.memberId && context.memberId !== current?.id ? undefined : context
    const expiries = inbox?.pendingIncomingExpiries ?? []
    const now = useOfferClock(expiries)
    return Math.max(0, (inbox?.pendingIncomingCount ?? 0) - expiries.filter(value => Date.parse(value) <= now).length)
}
