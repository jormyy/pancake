import { readScreenView, type ScreenScope } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import { sessionOwner } from '@/lib/session-cache-registry'
import { onLifecycle, readsAllowed } from '@/lib/lifecycle'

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
    let next = 0
    let running = false
    // A hidden or offline page stops where it is and finishes on return.
    const run = async () => {
        if (running) return
        running = true
        while (!cancelled && next < scopes.length && readsAllowed()) await readScreenView(scopes[next++]!).catch(() => {})
        running = false
    }
    const stopResume = onLifecycle(['visible', 'online'], () => { void run() })
    if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(() => { void run() }, { timeout: IDLE_TIMEOUT })
    else timer = setTimeout(() => { void run() }, DEFER_DELAY)
    return () => {
        cancelled = true
        stopResume()
        if (timer !== undefined) clearTimeout(timer)
        if (idle !== undefined && typeof cancelIdleCallback === 'function') cancelIdleCallback(idle)
    }
}
