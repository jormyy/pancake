import { SavedScreenTab, useShownDay } from '@/contexts/saved-screen-day'
import { useLeagueDay } from '@/hooks/use-league-day'
import { leagueTimezone } from '@/lib/league-timezones'
import { useBrowserReadActivity } from '@/hooks/use-browser-read-activity'
import { useIsFocused } from '@/lib/navigation'
import { usePanelActivity } from '@/contexts/panel-activity'
import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { cachedScreenView, overtakenScreenView, previousScreenDay, subscribeScreenContext, invalidateScreenView, invalidateScreenViews, readScreenView as readCachedScreenView, revalidateScreenVersion, saveScreenView, screenCacheKey, subscribeScreenView, type ScreenScope, type ViewContext } from '@/lib/cache/screen-cache'
import { answeredByPress, endPress } from '@/lib/cache/press-reads'
import { sessionGeneration } from '@/lib/session-cache-registry'
import { useSessionGeneration } from '@/hooks/use-session-generation'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { deferLeagueRefresh, listenForLeagueChanges } from '@/lib/league-changes'
import { useLiveViewRecovery } from '@/hooks/use-live-view-recovery'
import { useScope } from '@/hooks/use-scope'
import { homeHintAffects } from '@pancake/core'
import { onLifecycle } from '@/lib/lifecycle'

const noSubscription = () => () => {}

type RefreshWindow<T> = { limit: number; complete?: (first: T, current: () => boolean) => Promise<T> }

export function useScreenView<T>(scope: ScreenScope | null, enabled = true, options: {
    autoLoad?: boolean; publicLive?: boolean; savedDay?: boolean; refreshWindow?: () => RefreshWindow<T> | undefined
    read?: typeof readCachedScreenView
} = {}) {
    const readScreenView = options.read ?? readCachedScreenView
    const day = useLeagueDay(leagueTimezone(scope?.leagueId))
    const tab = useContext(SavedScreenTab)
    const focused = useIsFocused()
    const panelActive = usePanelActivity()
    const activity = useBrowserReadActivity()
    const admitted = enabled && focused && panelActive && activity.active
    const autoLoad = options.autoLoad !== false
    const key = scope ? screenCacheKey(scope) : null
    const generation = useSessionGeneration()
    const scopeTicket = useScope('use-screen-view', key, generation)
    const online = useOnlineStatus()
    const current = useRef(key)
    current.current = key
    const scopeRef = useRef(scope)
    scopeRef.current = scope
    const refreshWindow = useRef(options.refreshWindow)
    refreshWindow.current = options.refreshWindow
    const initial = scope ? cachedScreenView<T>(scope) : undefined
    const primed = useRef<{ key: string; generation: number; value: Promise<T>; ok: boolean; pressed: boolean } | null>(null)
    const effectRun = useRef(false)
    if (scope && key && autoLoad && admitted && online && !effectRun.current && primed.current === null && (!initial || !initial.dirty && answeredByPress(scope))) {
        // A caller's own read can add a check, so it still runs on an answer the press already has.
        const taken = initial && readScreenView === readCachedScreenView ? initial.value : undefined
        const value = taken === undefined ? readScreenView<T>(scope, { checkVersion: false }) : Promise.resolve(taken)
        const entry = { key, generation, value, ok: taken !== undefined, pressed: Boolean(initial) }
        void value.then(() => { entry.ok = true }, () => {})
        primed.current = entry
    }
    // The first render already says whether this opening still has a check to run, as the effect below does.
    const answered = initial !== undefined && primed.current?.ok === true
    const [state, setState] = useState({ key, generation, data: initial?.value, verified: answered,
        loading: Boolean(scope && (!initial || admitted && online && autoLoad && !answered)), error: null as Error | null })
    const owns = state.key === key && state.generation === generation
    const data = owns ? state.data : initial?.value
    const preview = options.savedDay && scope && data === undefined && !initial && focused && panelActive
        && scope.params?.date === day && tab === (scope.screen === 'home' ? '/' : `/${scope.screen}`)
    const saved = useSyncExternalStore(preview ? subscribeScreenContext : noSubscription,
        () => preview ? previousScreenDay<T>(scope) : undefined, () => undefined)
    const savedDay = saved?.scope.params?.date as string | undefined
    useShownDay(tab, savedDay)
    const recoveryEnabled = enabled && focused && panelActive && online && autoLoad
    const recoveryFailed = useLiveViewRecovery(scope, data, recoveryEnabled, generation, options.publicLive)
    const previousActivity = useRef({ key, generation, active: activity.active, recoveryEnabled })
    const request = useRef(0)
    const cancelScheduled = useRef<(() => void) | null>(null)
    const refresh = useCallback(async (force = false, checkVersion = true, params?: Record<string, unknown>) => {
        const selected = scopeRef.current
        if (!selected || !online || !admitted) return false
        // This covers the check planned for after the saved screen paints. A read that skips the version leaves it in place.
        if (checkVersion) cancelScheduled.current?.()
        const sequence = ++request.current
        const selectedKey = screenCacheKey(selected)
        setState(previous => previous.key === selectedKey ? {
            ...previous, loading: true, error: null,
            verified: previous.verified && checkVersion && !force && !params,
        } : previous)
        try {
            // A paged screen can refresh its visible window without changing the mounted key or explicit parameters.
            const window = params ? undefined : refreshWindow.current?.()
            const requestParams = window ? { ...selected.params, limit: window.limit } : params
            const requestScope = requestParams ? { ...selected, params: requestParams } : selected
            const revalidate = selected.screen === 'home' && checkVersion && !force && Boolean(cachedScreenView(requestScope))
            const live = () => sequence === request.current && current.current === selectedKey && sessionGeneration() === generation
            if (revalidate) await revalidateScreenVersion(requestScope)
            if (!live()) return false
            const first = await readScreenView<T>(requestScope, { force, checkVersion: revalidate ? false : checkVersion })
            if (!live()) return false
            const data = window?.complete ? await window.complete(first, live) : first
            if (!live()) return false
            if (requestParams) saveScreenView(selected, data, cachedScreenView(requestScope)?.version ?? '0')
            setState({ key: selectedKey, generation, data, verified: true, loading: false, error: null })
            return true
        } catch (cause) {
            if (sequence === request.current && current.current === selectedKey && sessionGeneration() === generation) setState(previous => ({ key: selectedKey, generation, verified: false, data: previous.key === selectedKey && previous.generation === generation ? previous.data : undefined, loading: false, error: cause instanceof Error ? cause : new Error(String(cause)) }))
            return false
        }
    }, [online, generation, admitted, readScreenView])
    useEffect(() => {
        effectRun.current = true
        const selected = scopeRef.current
        if (!selected) return
        const cached = cachedScreenView<T>(selected)
        const primedEntry = primed.current?.key === key && primed.current.generation === generation ? primed.current : null
        primed.current = null
        const primedPopulated = cached?.dirty === false && primedEntry?.ok === true
        const previous = previousActivity.current
        const resumingHome = selected.screen === 'home' && Boolean(cached) && previous.key === key && previous.generation === generation
            && previous.recoveryEnabled && recoveryEnabled && !previous.active && activity.active
        previousActivity.current = { key, generation, active: activity.active, recoveryEnabled }
        setState(shown => {
            const loading = Boolean(admitted && online && autoLoad && !primedPopulated)
            // An inactive screen can lose its cache slot without losing ownership of its mounted rows.
            if (!cached && shown.key === key && shown.generation === generation) return { ...shown, loading }
            // A retained panel can recheck the same live result. A disk snapshot or changed owner must earn verification first.
            const verified = primedPopulated || shown.verified && shown.key === key && shown.generation === generation
                && online && cached?.dirty === false && cached.value === shown.data
            return { key, generation, data: cached?.value, verified, loading, error: null }
        })
        const changed = selected.screen === 'home' && admitted && online ? deferLeagueRefresh(() => cachedScreenView(selected)?.dirty ? refresh(false, false) : true, 200) : null
        const stop = admitted && online ? subscribeScreenView(selected, () => {
            const next = cachedScreenView<T>(selected)
            // A cache publication cannot finish a caller's additional check or clear its failure.
            if (next && !next.dirty && readScreenView !== readCachedScreenView) {
                setState(shown => shown.loading || shown.error ? shown : { ...shown, data: next.value, verified: true })
                return
            }
            // This screen's own check is still running: show the newer data, but only its answer ends the check.
            if (next && !next.dirty) setState(shown => shown.loading && shown.key === key && shown.generation === generation
                ? { ...shown, data: next.value } : { key, generation, data: next.value, verified: true, loading: false, error: null })
            else if (next?.dirty && admitted && online) {
                if (selected.screen === 'home') changed?.trigger()
                else void refresh(false, false)
            } else if (!next) {
                const overtaken = overtakenScreenView<T>(selected)
                if (overtaken !== undefined) setState(shown => shown.loading && shown.data === undefined && shown.key === key && shown.generation === generation
                    ? { ...shown, data: overtaken } : shown)
            }
        }) : () => {}
        if (admitted && online) endPress(selected)
        const stopHints = admitted && online && selected.screen === 'home' && selected.leagueId ? listenForLeagueChanges(selected.leagueId, change => {
            if (!['score', 'stat', 'player_stats', 'game'].includes(change.topic)) return
            invalidateScreenViews(selected.leagueId!, entry => {
                if (entry.scope.screen !== 'home') return false
                const view = entry.value as { context?: ViewContext; matchup?: { roundStartWeek?: number; roundEndWeek?: number } } | undefined
                const context = view?.context
                return homeHintAffects(change, { seasonId: context?.seasonId, week: context?.weekNumber ?? undefined,
                    roundStartWeek: view?.matchup?.roundStartWeek, roundEndWeek: view?.matchup?.roundEndWeek })
            }, { scoreHint: true })
            if (!cachedScreenView(selected)) invalidateScreenView(selected)
        }) : () => {}
        let firstFrame: number | undefined
        let secondFrame: number | undefined
        let background: ReturnType<typeof setTimeout> | undefined
        const cancel = () => {
            clearTimeout(background)
            if (firstFrame !== undefined) cancelAnimationFrame(firstFrame)
            if (secondFrame !== undefined) cancelAnimationFrame(secondFrame)
        }
        cancelScheduled.current = cancel
        const primedRead = cached && (cached.dirty || !primedEntry?.pressed) ? null : primedEntry
        if (admitted && online && autoLoad && !primedPopulated) {
            // Nothing announces a name changed on another device, and Profile is one small read, so it starts at once.
            if (cached && !primedRead && selected.screen !== 'profile' && typeof requestAnimationFrame === 'function') {
                firstFrame = requestAnimationFrame(() => { secondFrame = requestAnimationFrame(() => { background = setTimeout(() => { void refresh(false, !resumingHome || recoveryFailed.current) }, 100) }) })
            } else if (cached && !primedRead) void refresh(false, !resumingHome || recoveryFailed.current)
            else if (primedRead) {
                const sequence = ++request.current
                const primedTicket = scopeTicket.latest(() => current.current === key && sequence === request.current)
                void primedRead.value.then(value => {
                    primedTicket.commit(() => setState({ key, generation, data: value, verified: true, loading: false, error: null }))
                }).catch(cause => {
                    primedTicket.commit(() => setState(shown => ({ key, generation, data: shown.key === key && shown.generation === generation ? shown.data : undefined, verified: false, loading: false, error: cause instanceof Error ? cause : new Error(String(cause)) })))
                })
            } else void refresh(false, false)
        }
        const stopLifecycle = onLifecycle(['visible', 'rejoin'], () => { if (admitted) void refresh() })
        return () => {
            cancel()
            request.current += 1
            if (primed.current?.key === key && primed.current?.generation === generation) primed.current = null
            changed?.cancel()
            stopHints()
            stop()
            stopLifecycle()
        }
    }, [key, admitted, online, generation, refresh, autoLoad, activity.active, recoveryEnabled, recoveryFailed, scopeTicket, readScreenView])
    if (saved) return { data: saved.value, savedDay, confirmed: false, loading: false, refreshing: online && admitted && state.loading,
        error: owns ? state.error : null, offline: !online, loaded: true, refresh }
    // Player rows can stay visible while their eligibility is still loading. A clean version check is refreshing only.
    const verified = owns && state.verified && (initial ? !initial.dirty && initial.value === data : !state.loading)
    const awaitingSupport = scope?.screen === 'players' && !scope.params?.includePlayerIds && admitted && autoLoad
        && data !== undefined && !verified && !(owns && state.error)
    const loading = enabled && online && (awaitingSupport || (owns ? state.loading && data === undefined : !initial))
    return { data, savedDay: undefined, confirmed: verified, loading, refreshing: owns && state.loading && data !== undefined, error: owns && state.error ? state.error : !online && data === undefined && scope ? new Error('Offline. Open this screen online first.') : null, offline: !online, loaded: data !== undefined, refresh }
}
