import { readScreenView, type ScreenScope } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { sessionOwner } from '@/lib/session-cache-registry'

const PREFETCH_TABS = ['history', 'draftBoard', 'seasons', 'mockRooms', 'settings'] as const
const ACTIVITY_PAGE = 20
const IDLE_TIMEOUT = 2_000
const DEFER_DELAY = 1_000

export function prefetchLeagueViews(leagueId: string, memberId: string): () => void {
    if (!sessionOwner()) return () => {}
    const scopes: ScreenScope[] = []
    for (const tab of PREFETCH_TABS) {
        try {
            scopes.push(screenScope('league', leagueId, memberId, { tab, limit: ACTIVITY_PAGE }))
        } catch {
            return () => {}
        }
    }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let idle: number | undefined
    const run = async () => {
        for (const scope of scopes) {
            if (cancelled) return
            await readScreenView(scope).catch(() => {})
        }
    }
    if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(() => { void run() }, { timeout: IDLE_TIMEOUT })
    else timer = setTimeout(() => { void run() }, DEFER_DELAY)
    return () => {
        cancelled = true
        if (timer !== undefined) clearTimeout(timer)
        if (idle !== undefined && typeof cancelIdleCallback === 'function') cancelIdleCallback(idle)
    }
}
