import { onLifecycle } from '@/lib/lifecycle'
import { formatLeagueDateTime } from '@/lib/timezone'
import { useEffect, useState } from 'react'
import { ScreenFrame } from '@/components/ui/ScreenFrame'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { Spinner } from '@/components/ui/Spinner'
import { Button } from '@/components/ui/Button'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { colors } from '@/constants/tokens'
import styles from './TeamTimelineScreen.module.css'
import { timelineMatches, timelineRelativeTime, type TimelineFilter } from '@/lib/timeline'
import { useTeamTimeline } from '@/lib/timeline/useTeamTimeline'

const filters: { value: TimelineFilter; label: string }[] = [
    { value: 'all', label: 'All' }, { value: 'claims', label: 'Claims' }, { value: 'trades', label: 'Trades' },
    { value: 'lineups', label: 'Lineups' }, { value: 'scores', label: 'Scores' },
]

export function TeamTimelineScreen({ leagueId, memberId, own = true, teamName, entityId, filter: initialFilter = 'all', enabled = true, online = true, showTitle = true, timezone }: {
    leagueId: string | null
    memberId: string | null
    own?: boolean
    teamName?: string
    entityId?: string
    filter?: TimelineFilter
    enabled?: boolean
    online?: boolean
    showTitle?: boolean
    timezone?: string
}) {
    const timeline = useTeamTimeline({ leagueId, memberId, enabled, online })
    const [filter, setFilter] = useState(initialFilter)
    const [focusedEntity, setFocusedEntity] = useState(entityId)
    const [now, setNow] = useState(Date.now)
    useEffect(() => { setFilter(initialFilter); setFocusedEntity(entityId) }, [entityId, initialFilter, leagueId, memberId])
    const hasEvents = timeline.events.length > 0
    useEffect(() => {
        if (!enabled || !hasEvents) return
        let timer: ReturnType<typeof setInterval> | null = null
        const start = () => {
            if (timer !== null) return
            timer = setInterval(() => setNow(Date.now()), 60_000)
        }
        const stop = () => {
            if (timer === null) return
            clearInterval(timer)
            timer = null
        }
        if (typeof document === 'undefined' || document.visibilityState !== 'hidden') start()
        const unsubscribe = onLifecycle(['visible', 'hidden'], event => {
            if (event === 'hidden') stop()
            else { setNow(Date.now()); start() }
        })
        return () => {
            stop()
            unsubscribe()
        }
    }, [enabled, hasEvents])
    const focusedThread = timeline.events.find(event => event.entityId === focusedEntity || event.threadId === focusedEntity)?.threadId
    const events = timeline.events.filter(event => timelineMatches(event, filter)
        && (!focusedEntity || event.entityId === focusedEntity || Boolean(focusedThread && event.threadId === focusedThread)))
    return <ScreenFrame className={styles.frame}>
        <ScrollArea contentClassName={styles.content}>
            <div className={styles.intro}>
                {showTitle ? <span role="heading" aria-level={1} className={styles.title}>Timeline</span> : null}
                <span className={styles.body} role="status">{!online && hasEvents ? 'Offline. Showing saved activity.' : teamName ? `${teamName} activity` : own ? 'Your team activity' : 'Team activity'}</span>
            </div>
            <SegmentedControl options={filters} value={filter} onChange={setFilter} aria-label="Timeline filter" scrollable />
            {focusedEntity ? <Button variant="ghost" size="sm" title="Show all team activity" style={{ alignSelf: 'flex-start' }} onClick={() => setFocusedEntity(undefined)} /> : null}
            {online && timeline.error && !timeline.pageFailed ? <div role="alert" className={styles.error}>
                <span className={styles.errorText}>{timeline.error}</span>
                <Button variant="outline" size="sm" title="Try again" style={{ alignSelf: 'flex-start' }} onClick={() => { void timeline.retry() }} />
            </div> : null}
            {timeline.loading && !timeline.events.length ? <Spinner aria-label="Loading timeline" color={colors.primary} /> : null}
            {timeline.unavailable ? hasEvents ? null : <span role="status" className={styles.body}>
                {online ? 'Timeline unavailable.' : "You're offline. Reconnect to load the timeline."}
            </span> : !timeline.loading && !timeline.error && !events.length ? <span className={styles.body}>
                {timeline.hasMore ? 'No matching activity on this page. Load older activity to continue.' : 'No activity here yet. Team results appear here when they happen.'}
            </span> : null}
            <div className={styles.events}>
                {events.map(event => {
                    const formattedDate = formatLeagueDateTime(event.createdAt, timezone)
                    return <div key={event.id} className={styles.event}>
                    <span aria-label={formattedDate} className={styles.meta}>{`${timelineRelativeTime(event.createdAt, now, timezone)} · ${formattedDate}`}</span>
                    <span className={styles.summary}>{event.summary}</span>
                    {event.reason !== null ? <span className={styles.reason}>{event.reason}</span> : null}
                    {typeof event.detail.bid_amount === 'number' ? <span className={styles.body}>Bid: ${event.detail.bid_amount}</span> : null}
                </div>
                })}
            </div>
            {timeline.hasMore ? <div className={styles.older}>
                <Button variant="outline" size="sm" disabled={timeline.loadingMore || !timeline.canPage}
                    title={timeline.loadingMore ? 'Loading older activity…' : timeline.pageFailed ? 'Try again' : 'Load older activity'} onClick={() => { void timeline.loadMore() }} />
                {online && timeline.pageFailed ? <span role="alert" className={styles.olderError}>Could not load older activity.</span> : null}
            </div> : null}
        </ScrollArea>
    </ScreenFrame>
}
