import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { createLivePoller, fetchLiveSnapshot, gamePhase, type LiveSnapshot } from '@pancake/core'
import { useBrowserReadActivity } from '@/hooks/use-browser-read-activity'
import { usePanelActivity } from '@/contexts/panel-activity'
import type { LiveViewGame } from '@/lib/cache/view-types'

// A game still "Scheduled" this long after tip-off was postponed or lost its status, so it stops polling.
const PAST_TIP_LIMIT_MS = 6 * 60 * 60_000

export function liveSnapshotDates(games: readonly LiveViewGame[], date: string, now: number): string {
    return [...new Set(games.filter(game => {
        const phase = gamePhase(game)
        return phase === 'live' || phase === 'finalPending'
            || phase === 'upcoming' && game.game_time != null && Date.parse(game.game_time) <= now
                && now - Date.parse(game.game_time) < PAST_TIP_LIMIT_MS
    }).map(game => game.game_date || date))].sort().join(',')
}

export { keepNewestGames } from '@pancake/core'

export function usePublicLiveSnapshot(date: string, games: readonly LiveViewGame[], enabled: boolean) {
    const activity = useBrowserReadActivity()
    const panelActive = usePanelActivity()
    const [snapshots, setSnapshots] = useState<Record<string, LiveSnapshot | null>>({})
    const retainedDay = useEffectEvent((day: string) => snapshots[day])
    const [time, setTime] = useState(Date.now)
    const pollers = useRef(new Map<string, ReturnType<typeof createLivePoller>>())
    // Pass state time rather than Date.now() so the React Compiler invalidates datesKey when the wake timer fires.
    const datesKey = liveSnapshotDates(games, date, time)
    useEffect(() => {
        if (!enabled || !activity.active || !panelActive) return
        const now = Date.now()
        const upcoming = games.filter(game => gamePhase(game) === 'upcoming' && game.game_time)
            .map(game => Date.parse(game.game_time!)).filter(Number.isFinite)
            // Wake at each tip-off to start polling, and again where a game that never started stops.
            .flatMap(tip => [tip, tip + PAST_TIP_LIMIT_MS])
        if (upcoming.some(value => value <= now && value > time)) { setTime(now); return }
        const next = upcoming.filter(value => value > now)
        if (!next.length) return
        const timer = setTimeout(() => setTime(Date.now()), Math.min(2_147_483_647, Math.max(1, Math.min(...next) - now + 1)))
        return () => clearTimeout(timer)
    }, [games, enabled, time, activity.active, panelActive])
    useEffect(() => {
        const dates = new Set(datesKey ? datesKey.split(',') : [])
        for (const [day, poller] of pollers.current) if (!dates.has(day)) { poller.dispose(); pollers.current.delete(day) }
        for (const day of dates) {
            let poller = pollers.current.get(day)
            if (!poller) {
                // An uncached date can briefly remove every game. A replacement poller's first reply may be older.
                poller = createLivePoller({ initialSnapshot: retainedDay(day),
                    load: (day, signal) => fetchLiveSnapshot(`/api/live/${day}`, signal),
                    onSnapshot: snapshot => { if (pollers.current.has(day)) setSnapshots(previous => ({ ...previous, [day]: snapshot ?? previous[day] ?? null })) } })
                pollers.current.set(day, poller)
            }
            poller.update({ date: day, active: enabled, visible: activity.active && panelActive, online: activity.active })
        }
    }, [datesKey, enabled, activity.active, panelActive])
    useEffect(() => () => { for (const poller of pollers.current.values()) poller.dispose(); pollers.current.clear() }, [])
    const sources = useMemo(() => datesKey ? datesKey.split(',').map(day => snapshots[day] ?? null) : [], [datesKey, snapshots])
    return { snapshot: sources[0] ?? null, snapshots: sources, active: enabled && Boolean(datesKey),
        mode: sources.some(source => source?.mode === 'database') ? 'database' : sources.some(source => source?.mode === 'public') ? 'public' : undefined }
}
