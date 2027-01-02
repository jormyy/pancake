import { cachedScreenView, readScreenView, revalidateScreenVersion, screenCacheKey, screenReadPending, subscribeScreenView, type ScreenScope } from '@/lib/cache/screen-cache'
import { leagueVersionSnapshot } from '@/lib/league-version'
import { onLifecycle } from '@/lib/lifecycle'
import { onSessionCachesCleared } from '@/lib/session-cache-registry'

/** A press older than this did not lead straight to its page, so the page checks that answer like any saved one. */
const PRESS_LASTS = 2_000

const presses = new Map<string, { answered: boolean; end: () => void }>()
const endPresses = () => { for (const press of [...presses.values()]) press.end() }
onSessionCachesCleared(endPresses)
// A change can go unheard while the app is away, so an answer from before then needs checking like any saved one.
onLifecycle(['hidden', 'offline', 'rejoin'], endPresses)

/** Starts a page's first read at the press that opens it. A page already saved is left alone: it checks itself on opening. */
export function readOnPress(scope: ScreenScope): void {
    if (cachedScreenView(scope) || screenReadPending(scope)) return
    const key = screenCacheKey(scope)
    // Listening from the press lets a league change reach the answer before its page is there to listen.
    const stop = subscribeScreenView(scope, () => {})
    const timer = setTimeout(() => press.end(), PRESS_LASTS)
    const press = { answered: false, end: () => {
        clearTimeout(timer)
        if (presses.get(key) === press) presses.delete(key)
        stop()
    } }
    presses.set(key, press)
    readScreenView(scope).then(() => { press.answered = true }, () => undefined)
    // Players also checks the league's version before it offers Claim.
    if (scope.screen === 'players' && scope.leagueId && leagueVersionSnapshot(scope.leagueId).needsVerification) {
        void revalidateScreenVersion(scope).catch(() => undefined)
    }
}

/** True when the press opening this page already has the server's answer, so the page needs no second read. */
export function answeredByPress(scope: ScreenScope): boolean {
    return presses.get(screenCacheKey(scope))?.answered === true
}

/** Called once the page is open and listening: from then on it checks its own data. */
export function endPress(scope: ScreenScope): void {
    presses.get(screenCacheKey(scope))?.end()
}
