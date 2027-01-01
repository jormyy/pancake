import { gameAvailable } from '@pancake/core'
import { useMatchupGameTimes } from '@/hooks/use-matchup-game-times'
import { sameMatchupGame, type MatchupGame } from '@/lib/game-clock'
import type { LeagueInfo } from '@/types/app'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useIsFocused } from '@/lib/navigation'
import { useScreenView } from '@/hooks/use-screen-view'
import { screenScope } from '@/lib/cache/screen-scope'
import type { HomeView } from '@/lib/cache/view-types'
import type { MatchupContext } from '@/lib/scoring'
import type { NBAGameRow, LiveStatLine } from '@/lib/games'
import type { LeagueAnnouncement } from '@/lib/league-announcements'
import type { MatchupForecastDisplay } from '@/types/matchup-forecast'
import { formatLeagueClock, resolveLeagueTimezone, todayLeague } from '@/lib/timezone'
import { useLeagueDay } from '@/hooks/use-league-day'
import { usePublicLiveSnapshot } from '@/hooks/use-public-live-snapshot'
import { liveScoreView } from '@/lib/live-score-view'
import { gameClockLabel, gamePeriodLabel } from '@/lib/game-clock'
import { onSessionCachesCleared } from '@/lib/session-cache-registry'

// A page outside the tabs unmounts the screen that opened it. Back must show the day the person left, while a new
// visit opens on today, so each history entry keeps its own day for the same team, league day and timezone.
const shownDays = new Map<string, { identity: string; date: string }>()
onSessionCachesCleared(() => shownDays.clear())

type HomePayload = HomeView & { forecast: MatchupForecastDisplay | null; announcements: LeagueAnnouncement[]; todaysGames: NBAGameRow[]; liveStats: Record<string, LiveStatLine>; startedTeams: string[]; teamMatchups: Record<string, { opponent: string; isHome: boolean }> }

function sameLiveStatLine(a: LiveStatLine, b: LiveStatLine): boolean {
    return a.points === b.points && a.rebounds === b.rebounds && a.assists === b.assists && a.steals === b.steals
        && a.blocks === b.blocks && a.turnovers === b.turnovers && a.threeMade === b.threeMade && a.fgMade === b.fgMade
        && a.fgAttempted === b.fgAttempted && a.ftMade === b.ftMade && a.ftAttempted === b.ftAttempted && a.fouls === b.fouls
        && a.doubleDouble === b.doubleDouble && a.tripleDouble === b.tripleDouble && a.minutesPlayed === b.minutesPlayed
        && a.didNotPlay === b.didNotPlay && a.source === b.source && a.onCourt === b.onCourt
}

function reuseValues<T>(previous: Map<string, T>, next: Map<string, T>, same: (a: T, b: T) => boolean): Map<string, T> {
    if (previous.size !== next.size) return next
    let stable = true
    for (const [key, value] of next) {
        const prior = previous.get(key)
        if (prior === undefined) { stable = false; break }
        if (prior === value) continue
        if (same(prior, value)) next.set(key, prior)
        else stable = false
    }
    return stable ? previous : next
}

function reuseSet(previous: Set<string>, next: Set<string>): Set<string> {
    if (previous.size !== next.size) return next
    for (const value of next) if (!previous.has(value)) return next
    return previous
}

export function useMatchupData(current: { id: string; team_name?: string | null; role?: string } | null, user: { id: string } | null, league: Pick<LeagueInfo, 'id'> & Partial<LeagueInfo> | null, membershipValidated = true, membershipError: Error | null = null, refreshMemberships?: () => Promise<void>, matchupId?: string, initialDate?: string, entry?: string) {
    const focused = useIsFocused()
    const timezone = resolveLeagueTimezone(league?.timezone)
    const day = useLeagueDay(timezone)
    const identity = JSON.stringify([user?.id, league?.id, current?.id, timezone, day, matchupId, initialDate])
    const shownDay = entry ? shownDays.get(entry) : undefined
    const returnDate = shownDay?.identity === identity ? shownDay.date : undefined
    const [selection, setSelection] = useState({ identity, date: returnDate ?? initialDate ?? todayLeague(timezone), returned: Boolean(returnDate) })
    if (selection.identity !== identity) setSelection({ identity, date: returnDate ?? initialDate ?? day, returned: Boolean(returnDate) })
    const requestedDate = selection.identity === identity ? selection.date : returnDate ?? initialDate ?? day
    const identified = Boolean(entry && current && user && league)
    useEffect(() => {
        if (!identified || !entry) return
        shownDays.delete(entry)
        shownDays.set(entry, { identity, date: requestedDate })
        if (shownDays.size > 40) shownDays.delete(shownDays.keys().next().value!)
    }, [identified, entry, identity, requestedDate])
    const [publicLive, setPublicLive] = useState(false)
    const view = useScreenView<HomePayload>(current && user && league ? screenScope('home', league.id, current.id, { date: requestedDate, ...(matchupId ? { matchupId } : {}) }, user.id) : null, focused && membershipValidated && !membershipError, { publicLive, savedDay: !matchupId && !initialDate && requestedDate === day })
    const refreshView = view.refresh
    const data = view.data
    const offline = view.offline || Boolean(view.savedDay)
    const retainedRef = useRef<{ identity: string; value: HomePayload } | null>(null)
    if (data && !view.savedDay) retainedRef.current = { identity, value: data }
    const retained = !data && retainedRef.current?.identity === identity ? retainedRef.current.value : undefined
    // A returned day that cannot load has no earlier matchup to stand on, so the page would have no day picker to leave by.
    if (selection.returned && view.error && !data && !retained) setSelection({ identity, date: initialDate ?? day, returned: false })
    const selectedDate = data?.selectedDate ?? requestedDate
    const live = usePublicLiveSnapshot(selectedDate, data?.liveGames ?? data?.todaysGames ?? [], !view.savedDay && Boolean(data?.liveBasis?.length)
        && focused && membershipValidated && !membershipError)
    const display = useMemo(() => {
        if (!data || view.savedDay) return null
        const source = (data.context as HomePayload['context'] & { league?: { scoring_settings?: unknown } }).league?.scoring_settings ?? league?.scoring_settings
        const settings = Object.fromEntries(Object.entries(source && typeof source === 'object' && !Array.isArray(source) ? source : {})
            .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])))
        return liveScoreView(data, live.snapshots ?? live.snapshot, settings, Date.now())
    }, [data, live.snapshot, live.snapshots, league?.scoring_settings, view.savedDay])
    useEffect(() => { setPublicLive(live.active && (live.mode ?? live.snapshot?.mode) === 'public' && display?.delayed === false) }, [live.active, live.mode, live.snapshot?.mode, display?.delayed])
    const matchup = data ? display?.matchup ?? data.matchup : retained?.matchup ?? null
    const setSelectedDate = useCallback((date: string) => setSelection({ identity, date, returned: false }), [identity])
    const refresh = useCallback(async () => { if (membershipError) await refreshMemberships?.(); await refreshView(true) }, [membershipError, refreshMemberships, refreshView])
    const latestSelection = useRef({ identity, date: requestedDate })
    latestSelection.current = { identity, date: requestedDate }
    const loadMyLineup = useCallback(async (_matchup: MatchupContext, date: string) => { if (latestSelection.current.identity !== identity || latestSelection.current.date !== requestedDate) return false; if (date !== requestedDate && date !== selectedDate) return false; return refreshView(true) }, [identity, requestedDate, selectedDate, refreshView])
    const loadLineups = loadMyLineup
    const refreshSilently = useCallback(async () => refreshView(false, false), [refreshView])
    const gameTimes = useMatchupGameTimes(display?.todaysGames ?? data?.todaysGames ?? retained?.todaysGames ?? [], (data?.context as HomePayload['context'] & { league?: { timezone?: string } })?.league?.timezone ?? timezone)
    const delayed = live.active && display?.delayed === true
    const matchupsRef = useRef<Map<string, MatchupGame>>(new Map())
    const verifiedPeriodsRef = useRef<{ key: string; periods: Map<string, string> }>({ key: '', periods: new Map() })
    const displayMatchups = useMemo(() => {
        const periodKey = `${identity}|${selectedDate}`
        if (verifiedPeriodsRef.current.key !== periodKey) verifiedPeriodsRef.current = { key: periodKey, periods: new Map() }
        const verifiedPeriods = verifiedPeriodsRef.current.periods
        const matchups = new Map<string, MatchupGame>(Object.entries(data?.teamMatchups ?? {}))
        for (const game of display?.todaysGames ?? data?.todaysGames ?? retained?.todaysGames ?? []) {
            const gameTime = gameTimes?.values.get(game.id)
            const timezone = gameTimes?.timezone
            const reported = gameClockLabel({ status: game.status, statusText: game.game_status_text })
            const activeClock = game.status === 'InProgress' && gameAvailable(game) && reported !== 'Delayed' && reported !== 'Final pending'
            const clockVerified = !offline && (
                display?.verifiedClocks.has(game.id) || (!game.liveFeed && (!live.active || display?.clockMode === 'database') && data?.context?.stale !== true)
            )
            if (!activeClock) verifiedPeriods.delete(game.id)
            else if (clockVerified) {
                const period = gamePeriodLabel(game.game_status_text)
                if (period) verifiedPeriods.set(game.id, period)
            }
            const clockUnavailable = activeClock && (!clockVerified || !reported)
            const liveLabel = clockUnavailable ? null : reported
            const tip = !reported && game.status !== 'InProgress' && gameTime ? formatLeagueClock(gameTime, timezone) : null
            const statusLabel = liveLabel ?? (tip && tip !== 'unknown' ? tip : null)
            const info = { gameTime, status: game.status, statusText: game.game_status_text, timezone, statusLabel,
                ...(game.liveVerified != null || game.liveFeed?.source ? { hasLiveBox: true } : {}),
                ...(clockUnavailable ? { clockUnavailable: true, lastKnownPeriod: verifiedPeriods.get(game.id) ?? null } : {}) }
            matchups.set(game.home_team, { opponent: game.away_team, isHome: true, ...info })
            matchups.set(game.away_team, { opponent: game.home_team, isHome: false, ...info })
        }
        const stable = reuseValues(matchupsRef.current, matchups, sameMatchupGame)
        matchupsRef.current = stable
        return stable
    }, [data, display, gameTimes, live.active, offline, identity, selectedDate, retained])
    const statsRef = useRef<Map<string, LiveStatLine>>(new Map())
    const liveStatsMap = useMemo(() => {
        const next = new Map(Object.entries(display?.liveStats ?? data?.liveStats ?? retained?.liveStats ?? {}))
        if (offline) {
            for (const [id, line] of next) if (line.onCourt) next.set(id, { ...line, onCourt: false })
        }
        const stable = reuseValues(statsRef.current, next, sameLiveStatLine)
        statsRef.current = stable
        return stable
    }, [data, display, retained, offline])
    const startedTeamsRef = useRef<Set<string>>(new Set())
    const startedTeams = useMemo(() => {
        const stable = reuseSet(startedTeamsRef.current, new Set(data?.startedTeams ?? retained?.startedTeams ?? []))
        startedTeamsRef.current = stable
        return stable
    }, [data, retained])
    const onCourtRef = useRef<Set<string>>(new Set())
    const onCourt = useMemo(() => {
        const stable = reuseSet(onCourtRef.current, new Set(offline ? [] : display?.onCourt ?? []))
        onCourtRef.current = stable
        return stable
    }, [display, offline])
    const gameSnapshot = useMemo(() => ({ todaysGames: display?.todaysGames ?? data?.todaysGames ?? retained?.todaysGames ?? [], liveStats: liveStatsMap, startedTeams, onCourt, teamMatchups: displayMatchups, freshness: offline ? 'offline' as const : delayed ? 'failed' as const : data ? 'fresh' as const : 'refreshing' as const }), [data, display, displayMatchups, liveStatsMap, startedTeams, onCourt, offline, delayed, retained])
    const announcements = useMemo(() => ({ announcements: data?.announcements ?? retained?.announcements ?? [], loaded: view.loaded || Boolean(view.error), refreshing: view.refreshing, refresh }), [data, retained, view.loaded, view.error, view.refreshing, refresh])
    const forecastState = useMemo(() => ({ forecast: data?.forecast ?? retained?.forecast ?? null, pending: view.loading, error: Boolean(view.error), stale: (data ?? retained)?.forecast?.stale === true || offline || view.refreshing }), [data, retained, view.loading, view.error, offline, view.refreshing])
    return { timezone: gameTimes?.timezone, emptyConfirmed: data?.matchup === null && !membershipError, matchup, leagueMatchups: display?.leagueMatchups ?? data?.leagueMatchups ?? retained?.leagueMatchups ?? [], weekDays: data?.weekDays ?? retained?.weekDays ?? [], selectedDate, setSelectedDate, myLineup: data?.myLineup ?? null, oppLineup: data?.oppLineup ?? null, matchupLoading: !membershipError && view.loading, matchupRefreshing: view.refreshing, lineupLoading: view.loading, lineupError: Boolean(view.error), error: membershipError?.message ?? view.error?.message ?? null, refresh, loadMyLineup, loadLineups, refreshSilently, announcements, forecastState, liveSnapshot: gameSnapshot, liveDelayed: delayed }
}
