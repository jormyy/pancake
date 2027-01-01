import type { PointerEvent } from 'react'
import { keepsTab } from '@/contexts/kept-tab'
import { useLeagueContext } from '@/contexts/league-context'
import { readOnPress } from '@/lib/cache/press-reads'
import type { ScreenScope } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { readsAllowed } from '@/lib/lifecycle'
import { readPlayerSort } from '@/lib/player-search-sort'
import { readScreenSection } from '@/lib/screen-section'
import { sessionOwner } from '@/lib/session-cache-registry'
import { normalizeTradeTab } from '@/lib/trade-ui-model'

/** Exactly what each tab's page first asks for. Any other scope would be a wasted read. */
function firstRead(href: string, accountId: string, leagueId: string, memberId: string): ScreenScope | undefined {
    switch (href) {
        case '/': return screenScope('home', leagueId, memberId, {}, accountId)
        case '/roster': return screenScope('roster', leagueId, memberId, {}, accountId)
        case '/players': {
            if ((readScreenSection(accountId, memberId, 'players') ?? 'players') !== 'players') return undefined
            const sort = readPlayerSort()
            return screenScope('players', leagueId, memberId, {
                query: '', position: 'ALL', teams: [], playing: 'all', availability: 'free_agents', rookiesOnly: false, health: 'all',
                sortBy: sort.mode, sortDir: sort.dir, limit: 20,
            }, accountId)
        }
        case '/trades': {
            const tab = normalizeTradeTab(readScreenSection(accountId, memberId, 'trades'))
            if (tab === 'block') return screenScope('trade-block', leagueId, memberId, {}, accountId)
            return tab === 'offers' ? screenScope('trades', leagueId, memberId, { tab, limit: 10, offerDecisions: true }, accountId) : undefined
        }
        case '/league': return screenScope('league', leagueId, memberId, { tab: 'results', limit: 20 }, accountId)
        case '/profile': return { screen: 'profile', accountId }
    }
}

/** Starts the read of the tab being pressed, which its page then joins. It renders nothing, so a touch keeps its click. */
export function useTabReads(): (href: string, event: PointerEvent) => void {
    const { current, currentLeague, membershipValidated } = useLeagueContext()
    const memberId = current?.id
    const leagueId = currentLeague?.id
    return (href, event) => {
        if (!event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        // A page still built resumes where it was left, which can be another section, and reads for itself.
        if (keepsTab(href)) return
        const accountId = sessionOwner()
        if (!membershipValidated || !accountId || !memberId || !leagueId || !readsAllowed()) return
        const scope = firstRead(href, accountId, leagueId, memberId)
        if (scope) readOnPress(scope)
    }
}
