import { useCallback, useEffect, useRef, useState } from 'react'
import { getTeamTimeline, type TimelineCursor, type TimelineEvent } from '@/lib/timeline'
import { sessionGeneration } from '@/lib/session-cache-registry'

type TimelineState = {
    key: string | null
    events: TimelineEvent[]
    cursor: TimelineCursor | null
    hasMore: boolean
    loading: boolean
    loadingMore: boolean
    error: string | null
    errorSource: 'refresh' | 'page' | null
}
const emptyState = (key: string | null): TimelineState => ({
    key, events: [], cursor: null, hasMore: false, loading: key !== null, loadingMore: false, error: null, errorSource: null,
})

export function useTeamTimeline({ leagueId, memberId, enabled = true, online = true }: {
    leagueId: string | null
    memberId: string | null
    enabled?: boolean
    online?: boolean
}) {
    const generation = sessionGeneration()
    const key = enabled && leagueId && memberId ? JSON.stringify([generation, leagueId, memberId]) : null
    const activeKey = useRef(key)
    activeKey.current = online ? key : null
    const sequence = useRef(0)
    const pendingPage = useRef<symbol | null>(null)
    const [state, setState] = useState<TimelineState>(() => emptyState(key))
    const current = state.key === key ? state : emptyState(key)
    const stateRef = useRef(current)
    stateRef.current = current

    const refresh = useCallback(async () => {
        if (!key || !leagueId || !memberId || !online || activeKey.current !== key || sessionGeneration() !== generation) return
        const request = ++sequence.current
        pendingPage.current = null
        setState(previous => ({ ...(previous.key === key ? previous : emptyState(key)), loading: true, loadingMore: false, error: null, errorSource: null }))
        const valid = () => activeKey.current === key && sequence.current === request && sessionGeneration() === generation
        try {
            // A reconnect must not briefly publish just page one or append old rows to a newly authorized result.
            const depth = stateRef.current.events.length
            let page = await getTeamTimeline(leagueId, memberId)
            const events = [...page.events]
            const known = new Set(events.map(event => event.id))
            while (valid() && page.hasMore && page.nextCursor && events.length < depth) {
                page = await getTeamTimeline(leagueId, memberId, page.nextCursor)
                const before = events.length
                for (const event of page.events) {
                    if (known.has(event.id)) continue
                    known.add(event.id)
                    events.push(event)
                }
                if (events.length === before && page.hasMore) throw new Error('The timeline changed. Try again.')
            }
            if (valid()) setState({ key, events, hasMore: page.hasMore, cursor: page.nextCursor, loading: false, loadingMore: false, error: null, errorSource: null })
        } catch (cause) {
            if (valid()) setState(previous => ({ ...previous, loading: false, error: message(cause), errorSource: 'refresh' }))
        }
    }, [generation, key, leagueId, memberId, online])

    useEffect(() => {
        // The first request after reconnect rechecks access. A previously saved cursor cannot authorize paging.
        if (!key || !online) setState(previous => key && previous.key === key
            ? { ...previous, loading: true, loadingMore: false } : emptyState(key))
        else void refresh()
        return () => { sequence.current += 1; pendingPage.current = null }
    }, [key, online, refresh])

    const loadMore = useCallback(async () => {
        const pageState = stateRef.current
        if (!online || activeKey.current !== key || sessionGeneration() !== generation || pageState.errorSource === 'refresh') return
        if (!key || !leagueId || !memberId || pageState.loading || !pageState.hasMore || !pageState.cursor || pendingPage.current) return
        const request = sequence.current
        const token = Symbol()
        pendingPage.current = token
        setState(previous => ({ ...previous, loadingMore: true, error: null, errorSource: null }))
        const valid = () => activeKey.current === key && sequence.current === request && sessionGeneration() === generation
        try {
            const page = await getTeamTimeline(leagueId, memberId, pageState.cursor)
            if (valid()) setState(previous => {
                const known = new Set(previous.events.map(event => event.id))
                return { ...previous, events: [...previous.events, ...page.events.filter(event => !known.has(event.id))],
                    cursor: page.nextCursor, hasMore: page.hasMore, loadingMore: false }
            })
        } catch (cause) {
            if (valid()) setState(previous => ({ ...previous, loadingMore: false, error: message(cause), errorSource: 'page' }))
        } finally {
            if (pendingPage.current === token) pendingPage.current = null
        }
    }, [generation, key, leagueId, memberId, online])

    return { events: current.events, unavailable: key === null || !online, loading: online && current.loading, loadingMore: online && current.loadingMore,
        canPage: online && !current.loading && current.errorSource !== 'refresh',
        hasMore: current.hasMore, error: current.error, pageFailed: current.errorSource === 'page', refresh, loadMore, retry: current.errorSource === 'page' ? loadMore : refresh }
}

function message(cause: unknown): string {
    // A dropped connection arrives as the browser's own text, such as "TypeError: Failed to fetch".
    if (cause && typeof cause === 'object' && 'message' in cause && typeof cause.message === 'string'
        && !/^TypeError\b/.test(cause.message)) return cause.message
    return 'Could not load the timeline. Try again.'
}
