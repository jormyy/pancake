import { LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import { readAssetLocks, type AssetLock } from '@/lib/locked-assets'
import { cachedScreenView, readScreenView, revalidateScreenVersion, subscribeScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import type { LineupView, RosterView } from '@/lib/cache/view-types'
import { LineupPinControl } from '@/components/LineupPinControl'
import { optimizeLineupDate, setLineupPlayerPin, type LineupPin } from '@/lib/lineup/pins'
import { IrNotices } from '@/components/lineup/IrNotices'
import { useAutoIrNotices } from '@/hooks/use-auto-ir-notices'
import { SectionBand } from '@/components/ui/SectionBand'
import { holdPwaUpdate } from '@/lib/pwa-update-guard'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { ScreenStatusScrollView as ScrollView, ScreenStatusOverlay, ScreenStatusProvider } from '@/components/ui/ScreenStatusOverlay'
import { DeferredContent } from '@/components/ui/DeferredContent'

import { DaySelector } from '@/components/DaySelector'

import { breakpoints, layout, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './lineup.module.css'
import { useLeagueContext } from '@/contexts/league-context'
import { onLifecycle, readsAllowed } from '@/lib/lifecycle'
import { useAuth } from '@/hooks/use-auth'
import { getGameDisplayState } from '@/lib/home-surface'
import { useLineupActions } from '@/hooks/use-lineup-actions'

import { leagueSnapshotRevision } from '@/lib/league-changes'
import { getErrorMessage } from '@/lib/shared/errors'
import { getLineupMoveTargetState, LineupContext, LineupPlayer, LineupSlot, WeekDay, type LineupMoveTargetState } from '@/lib/lineup'

import { todayLeague, resolveLeagueTimezone } from '@/lib/timezone'
import { useLeagueDay } from '@/hooks/use-league-day'
import { invalidateSeasonCache } from '@/lib/shared/season'
import { invalidateWeekNumberCache } from '@/lib/shared/week'
import { readStoredAuthState } from '@/lib/supabase'
import { sessionGeneration } from '@/lib/session-cache-registry'
import { useScope, type ScopeTicket } from '@/hooks/use-scope'
import { readLineupSnapshot, saveLineupSnapshot, discardLineupSnapshot, type LineupSnapshot } from '@/lib/lineup/snapshot'
import { decide } from '@/lib/decision'
import { rosterLimits } from '@/lib/roster-capacity'
import { useLocalSearchParams } from '@/lib/navigation'
import { type ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PressButton, MotionView } from '@/components/Motion'
import { Page, PageHeader, usePageMetrics } from '@/components/ui'
import { useGoBack } from '@/components/ui/useGoBack'

const TWO_COLUMN_MIN_WIDTH = 940

const SCROLL = { paddingTop: spacing.none, paddingBottom: spacing.lg, gap: spacing.md, width: '100%', maxWidth: layout.lineupMaxWidth, alignSelf: 'center' } as const
const SCROLL_WIDE = { maxWidth: 2 * layout.lineupMaxWidth }
const SCROLLER = { flex: 1, minHeight: 0 }
const FIRST_SECTION_LABEL = { marginBottom: spacing.none }

type LineupRowProps = {
    index: number
    isSelected: boolean
    liveTeams: Set<string>
    startedTeams: Set<string>
    teamMatchups: Map<string, { opponent: string; isHome: boolean }>
    onClick: () => void
    disabled: boolean
    readOnly: boolean
    targetState: LineupMoveTargetState
    locks: readonly AssetLock[]
    pinDisabled: boolean
    pin: LineupPin
    onPinChange: (player: LineupPlayer, pin: LineupPin) => void
    pinCompact: boolean
}

const StarterRow = memo(function StarterRow({
    slot,
    index,
    isSelected,
    liveTeams,
    startedTeams,
    teamMatchups,
    onClick,
    disabled,
    readOnly,
    targetState,
    locks,
    pinDisabled,
    pin,
    onPinChange,
    pinCompact,
}: LineupRowProps & { slot: LineupSlot }) {
    const p = slot.player
    const isLocked = !!(p?.nbaTeam && startedTeams.has(p.nbaTeam))
    const isLive = !!(p?.nbaTeam && liveTeams.has(p.nbaTeam))
    const status = isLocked ? isLive ? 'LIVE' : 'LOCK' : targetState === 'valid' ? 'MOVE' : ''
    const starterMatchup = p?.nbaTeam ? teamMatchups.get(p.nbaTeam) : undefined
    const starterMatchupLabel = p?.nbaTeam
        ? (starterMatchup ? `${starterMatchup.isHome ? 'vs' : '@'} ${starterMatchup.opponent}` : '· No game')
        : null

    return (
        <div className={cx(
            styles.rowLine,
            index > 0 && styles.divider,
            isSelected && styles.selectedRow,
            targetState === 'valid' && styles.validTargetRow,
            targetState === 'invalid' && styles.invalidTargetRow,
        )}><PressButton
            className={styles.slotRow}
            onClick={onClick}
            disabled={disabled || isLocked || targetState === 'invalid'}
            disabledOpacity={readOnly ? 1 : undefined}
            aria-label={p ? `${slot.slotType} ${p.displayName}` : `Empty ${slot.slotType} slot`}
            aria-description={targetState === 'valid' ? `Move here to use the ${slot.slotType} slot` : undefined}
            aria-selected={isSelected} aria-disabled={disabled || isLocked || targetState === 'invalid'}
        >
            <span className={cx(styles.slotLabel, styles.oneLine)}>{slot.slotType}</span>
            {p ? (
                <>
                    <PlayerRowContent name={p.displayName} nbaId={p.nbaId} team={p.nbaTeam} positions={p.eligiblePositions}
                        playerId={p.playerId} yearsExp={p.yearsExp} careerGames={p.careerGames} injuryStatus={p.injuryStatus} stats={starterMatchupLabel ?? undefined} />
                    {pinCompact ? null : <span className={isLocked ? styles.lockedStatus : styles.moveStatus}>{status}</span>}
                </>
            ) : (
                <span className={styles.emptySlot}>Empty</span>
            )}
        </PressButton>
            <LockedAssetNotice locks={locks} />
            {p && pinCompact && status ? <span className={isLocked ? styles.lockedStatus : styles.moveStatus}>{status}</span>
                : p ? <LineupPinControl key={p.playerId} compact={pinCompact} name={p.displayName} pin={pin} disabled={pinDisabled || isLocked}
                onChange={pin => onPinChange(p, pin)} /> : null}
        </div>
    )
})

const BenchRow = memo(function BenchRow({
    player,
    index,
    isSelected,
    liveTeams,
    startedTeams,
    teamMatchups,
    onClick,
    disabled,
    readOnly,
    targetState,
    locks,
    pinDisabled,
    pin,
    onPinChange,
    pinCompact,
}: LineupRowProps & { player: LineupPlayer }) {
    const isLocked = !!(player.nbaTeam && startedTeams.has(player.nbaTeam))
    const isLive = !!(player.nbaTeam && liveTeams.has(player.nbaTeam))
    const status = isLocked ? isLive ? 'LIVE' : 'LOCK' : targetState === 'valid' ? 'MOVE' : ''
    const benchMatchup = player.nbaTeam ? teamMatchups.get(player.nbaTeam) : undefined
    const injuryStatus = player.injuryStatus?.trim().toLowerCase() ?? ''
    const pinNote = injuryStatus === 'out' || injuryStatus.startsWith('ir')
        ? 'Pinned, but Out'
        : benchMatchup ? 'Pinned, no slot' : 'Pinned, no game'
    const benchMatchupLabel = player.nbaTeam
        ? (benchMatchup ? `${benchMatchup.isHome ? 'vs' : '@'} ${benchMatchup.opponent}` : '· No game')
        : null

    return (
        <div className={cx(
            styles.view,
            index > 0 && styles.divider,
            isSelected && styles.selectedRow,
            targetState === 'valid' && styles.validTargetRow,
            targetState === 'invalid' && styles.invalidTargetRow,
        )}><div className={styles.rowLine}><PressButton
            className={styles.benchRow}
            onClick={onClick}
            disabled={disabled || isLocked || targetState === 'invalid'}
            disabledOpacity={readOnly ? 1 : undefined}
            aria-label={`Bench ${player.displayName}`}
            aria-description={targetState === 'valid' ? 'Move here to place the selected player on the bench' : undefined}
            aria-selected={isSelected} aria-disabled={disabled || isLocked || targetState === 'invalid'}
        >
            <PlayerRowContent name={player.displayName} nbaId={player.nbaId} team={player.nbaTeam} positions={player.eligiblePositions}
                playerId={player.playerId} yearsExp={player.yearsExp} careerGames={player.careerGames} injuryStatus={player.injuryStatus} stats={benchMatchupLabel ?? undefined} />
            {pinCompact ? null : <span className={isLocked ? styles.lockedStatus : styles.moveStatus}>{status}</span>}
        </PressButton>
            <LockedAssetNotice locks={locks} />
            {pinCompact && status ? <span className={isLocked ? styles.lockedStatus : styles.moveStatus}>{status}</span>
                : <LineupPinControl compact={pinCompact} name={player.displayName} pin={pin} disabled={pinDisabled || isLocked}
                onChange={pin => onPinChange(player, pin)} />}
        </div>
            {pin === 'start' && !isLocked ? <span className={styles.pinNote}>{pinNote}</span> : null}
        </div>
    )
})

function LineupFrame({ inline, children }: { inline: boolean; children: ReactNode }) {
    return inline ? <div className={styles.view} aria-label="Your lineup">{children}</div> : <Page title="Lineup">{children}</Page>
}

function LineupBody({ inline, padX, twoColumn, children }: { inline: boolean; padX: number; twoColumn: boolean; children: ReactNode }) {
    const contentStyle = { ...SCROLL, paddingInline: padX, ...twoColumn ? SCROLL_WIDE : null }
    return inline ? <div className={styles.view} style={contentStyle}>{children}</div> : <ScrollView style={SCROLLER} contentContainerStyle={contentStyle}>{children}</ScrollView>
}

export function LineupEditor({ inline = false }: { inline?: boolean }) {
    const recoverLineup = useRef<(() => boolean) | null>(null)
    useEffect(() => holdPwaUpdate('lineup editor', () => recoverLineup.current?.() === true), [])
    const back = useGoBack('/roster')
    const { padX, usableWidth, compact: compactDays } = usePageMetrics()

    const twoColumn = !inline && usableWidth >= TWO_COLUMN_MIN_WIDTH
    const pinCompact = usableWidth < breakpoints.phone
    const { playerId: playerIdParam } = useLocalSearchParams<{ playerId?: string | string[] }>()
    const requestedPlayerId = Array.isArray(playerIdParam) ? playerIdParam[0] : playerIdParam
    const { user } = useAuth()
    const { current, currentLeague, online, membershipValidated, membershipError, refresh: refreshLeague } = useLeagueContext()
    const limits = rosterLimits(currentLeague)
    const userId = user?.id
    const memberId = current?.id
    const leagueId = currentLeague?.id
    const leagueRevision = JSON.stringify(currentLeague)
    const timezone = resolveLeagueTimezone(currentLeague?.timezone)
    const currentDay = useLeagueDay(timezone)
    const snapshotScope = useMemo(() => userId && memberId && leagueId
        ? { ownerId: userId, memberId, leagueId, day: currentDay } : null,
    [userId, memberId, leagueId, currentDay])

    const [ctx, setCtx] = useState<LineupContext | null>(null)
    const [weekDays, setWeekDays] = useState<WeekDay[]>([])
    const [selectedDate, setSelectedDate] = useState<string>(
        () => todayLeague(timezone),
    )
    const [starters, setStarters] = useState<LineupSlot[]>([])
    const [dataDate, setDataDate] = useState(selectedDate)
    const [bench, setBench] = useState<LineupPlayer[]>([])
    const [benchSlots, setBenchSlots] = useState(0)
    const [reserves, setReserves] = useState<{ ir: LineupPlayer[]; taxi: LineupPlayer[] }>({ ir: [], taxi: [] })
    const [pinSaving, setPinSaving] = useState(false)
    const pinPendingRef = useRef(false)
    const pinFlowRef = useRef(false)
    const [optimisticPins, setOptimisticPins] = useState<{ key: string; pins: Record<string, LineupPin> }>({ key: '', pins: {} })
    const [lineupLoading, setLineupLoading] = useState(true)
    const [lineupRefreshing, setLineupRefreshing] = useState(false)
    const [lineupError, setLineupError] = useState<string | null>(null)
    const preselectedKeyRef = useRef<string | null>(null)
    const ownerKey = snapshotScope ? `${snapshotScope.ownerId}:${snapshotScope.memberId}:${snapshotScope.leagueId}:${snapshotScope.day}` : null
    const activeOwnerRef = useRef(ownerKey)
    activeOwnerRef.current = ownerKey
    const loadScope = useScope(ownerKey)
    const selectedDateRef = useRef(selectedDate)
    selectedDateRef.current = selectedDate
    const [savedSnapshot, setSavedSnapshot] = useState(true)
    const [contextAuthority, setContextAuthority] = useState(false)
    const loadPendingRef = useRef<{ key: string; ticket: ScopeTicket; promise: Promise<boolean> } | null>(null)
    const [dataOwnerKey, setDataOwnerKey] = useState(ownerKey)
    const dataOwnerRef = useRef(dataOwnerKey)
    dataOwnerRef.current = dataOwnerKey

    const [liveView, setLiveView] = useState<{ owner: string | null; value?: LineupView }>(() => ({ owner: ownerKey, value: snapshotScope ? cachedScreenView<LineupView>(screenScope('lineup', snapshotScope.leagueId, snapshotScope.memberId, { date: selectedDate }, snapshotScope.ownerId))?.value : undefined }))
    const liveData = liveView.owner === ownerKey && liveView.value?.date === selectedDate ? liveView.value : undefined
    const pinScopeKey = ownerKey ? `${ownerKey}:${selectedDate}` : null
    const pinFor = (player: LineupPlayer): LineupPin => optimisticPins.key === pinScopeKey
        && Object.prototype.hasOwnProperty.call(optimisticPins.pins, player.playerId)
        ? optimisticPins.pins[player.playerId] : player.lineupPin ?? null
    const cachedRosterLocks = membershipValidated && userId && memberId && leagueId
        ? cachedScreenView<RosterView>(screenScope('roster', leagueId, memberId, {}, userId))?.value?.lockedAssets : undefined
    const lockedAssets = cachedRosterLocks ?? (liveData?.lockedAssets?.length ? liveData.lockedAssets : undefined)
    const locksFor = (player: LineupPlayer | null) => player
        ? lockedAssets?.filter(lock => lock.assetKind === 'player' && lock.assetId === player.playerId) ?? readAssetLocks(player) : []
    const startedTeams = useMemo(() => new Set(liveData?.startedTeams ?? []), [liveData])
    const todaysGames = useMemo(() => liveData?.games ?? [], [liveData])
    const teamMatchups = useMemo(() => new Map(Object.entries(liveData?.teamMatchups ?? {})), [liveData])
    const freshness = !online ? 'offline' as const : liveData ? 'fresh' as const : 'refreshing' as const
    const { ready: gamesReady, liveTeams } = useMemo(() => getGameDisplayState(todaysGames, freshness), [todaysGames, freshness])

    const readAllowed = useCallback(() => readsAllowed() && currentDay === todayLeague(timezone) && readStoredAuthState().session?.user.id === userId,
        [userId, currentDay, timezone])

    const applySnapshot = useCallback((value: Pick<LineupSnapshot, 'context' | 'date' | 'days' | 'starters' | 'bench' | 'benchSlots' | 'ir' | 'taxi' | 'optimizerEnabled'>, saved: boolean) => {
        setDataOwnerKey(ownerKey)
        setCtx(value.context)
        setWeekDays(value.days)
        setSelectedDate(value.date)
        setDataDate(value.date)
        selectedDateRef.current = value.date
        setStarters(value.starters)
        setBench(value.bench)
        setBenchSlots(value.benchSlots ?? 0)
        setReserves({ ir: value.ir ?? [], taxi: value.taxi ?? [] })
        setSavedSnapshot(saved)
        if (saved) setContextAuthority(false)
    }, [ownerKey])

    const failedLoad = useCallback((error: unknown) => {
        setContextAuthority(false)
        console.error(error)
        const code = (error as { code?: string; status?: number })?.code
        const status = (error as { status?: number })?.status
        if (snapshotScope && (['42501', '28000', 'PGRST301', 'PGRST302', 'PGRST303', 'PGRST116'].includes(code ?? '')
            || status === 401 || status === 403 || status === 404)) {
            discardLineupSnapshot(snapshotScope)
            setCtx(null)
            setStarters([])
            setBench([])
        }
        setSavedSnapshot(true)
        setLineupError(getErrorMessage(error) ?? 'Could not load lineup.')
    }, [snapshotScope])

    const missingContextPending = !snapshotScope && !membershipValidated && !membershipError
    const missingContextError = snapshotScope ? null : membershipError?.message ?? null
    const lastReadRef = useRef<{ ownerKey: string; generation: number; date: string; at: number; leagueRevision: string; streamRevision: string | null } | null>(null)
    const load = useCallback((requestedDate?: string, force = false): Promise<boolean> => {
        if (!snapshotScope || !ownerKey) {
            setCtx(null); setStarters([]); setBench([]); setWeekDays([])
            setLineupLoading(missingContextPending)
            setLineupError(missingContextError)
            return Promise.resolve(false)
        }
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return Promise.resolve(false)
        const wanted = requestedDate ?? (dataOwnerRef.current === ownerKey ? selectedDateRef.current : currentDay)
        const pendingKey = `${ownerKey}:${sessionGeneration()}:${online}:${wanted}:${leagueRevision}:${force ? 1 : 0}`
        const joinable = loadPendingRef.current
        if (joinable?.key === pendingKey && joinable.ticket.live()) return joinable.promise
        const ticket = loadScope.latest(readAllowed)
        const generation = sessionGeneration()
        const cached = readLineupSnapshot(snapshotScope, wanted)
        if (cached) applySnapshot(cached, true)
        else if (dataOwnerRef.current !== ownerKey) {
            setCtx(null); setStarters([]); setBench([]); setWeekDays([])
        } else if (!online) {

            setDataDate(''); setStarters([]); setBench([])
        }
        setLineupLoading(!cached)
        setLineupRefreshing(Boolean(cached && online))
        setSavedSnapshot(true)
        setContextAuthority(false)
        setLineupError(null)
        if (!online) {
            setLineupLoading(false)
            setLineupRefreshing(false)
            if (!cached) setLineupError('No saved lineup for this day. Connect to load it.')
            return Promise.resolve(false)
        }
        const task = (async () => {
            try {
                const lineup = await readScreenView<LineupView>(screenScope('lineup', snapshotScope.leagueId, snapshotScope.memberId, { date: wanted }, snapshotScope.ownerId), force ? { force: true } : undefined)
                const lineupCtx = { seasonId: lineup.context.seasonId!, seasonYear: lineup.context.seasonYear, weekNumber: lineup.context.weekNumber ?? 1, today: lineup.context.today }
                const date = lineup.date
                const value = { context: lineupCtx, date, days: lineup.weekDays, starters: lineup.starters, bench: lineup.bench, benchSlots: lineup.benchSlots, ir: lineup.ir, taxi: lineup.taxi, optimizerEnabled: lineup.optimizer?.enabled ?? false }
                return ticket.commit(() => {
                    setLiveView({ owner: ownerKey, value: lineup })
                    saveLineupSnapshot(snapshotScope, generation, value)
                    applySnapshot(value, false)
                    setContextAuthority(true)
                    lastReadRef.current = { ownerKey, generation, date, at: Date.now(), leagueRevision, streamRevision: leagueSnapshotRevision(snapshotScope.leagueId, 'lineup') }
                })
            } catch (error) {
                ticket.commit(() => {
                    lastReadRef.current = null
                    failedLoad(error)
                })
                return false
            } finally {
                ticket.commit(() => { setLineupLoading(false); setLineupRefreshing(false) })
            }
        })()
        const pending = { key: pendingKey, ticket, promise: task }
        loadPendingRef.current = pending
        void task.finally(() => {
            if (loadPendingRef.current !== pending) return
            loadPendingRef.current = null
            const lastRead = lastReadRef.current
            if (lastRead?.ownerKey === ownerKey && lastRead.generation === generation && lastRead.at === 0
                && ticket.live()) void load(selectedDateRef.current)
        })
        return task
    }, [snapshotScope, ownerKey, online, currentDay, applySnapshot, loadScope, readAllowed, failedLoad, leagueRevision, missingContextPending, missingContextError])

    useEffect(() => {
        if (!snapshotScope) return
        const scope = screenScope('lineup', snapshotScope.leagueId, snapshotScope.memberId, { date: selectedDate }, snapshotScope.ownerId)
        return subscribeScreenView(scope, () => { if (cachedScreenView(scope)?.dirty) { lastReadRef.current = null; if (!pinFlowRef.current) void load() } })
    }, [snapshotScope, selectedDate, load])

    const previousOnlineRef = useRef(online)
    const contextDayRef = useRef(currentDay)
    const leagueSnapshotRef = useRef(leagueRevision)
    useEffect(() => {
        if ((online && !previousOnlineRef.current) || contextDayRef.current !== currentDay || leagueSnapshotRef.current !== leagueRevision) {
            invalidateSeasonCache(leagueId)
            invalidateWeekNumberCache()
        }
        previousOnlineRef.current = online
        contextDayRef.current = currentDay
        leagueSnapshotRef.current = leagueRevision
        void load()
    }, [load, online, currentDay, leagueId, leagueRevision])
    useEffect(() => {
        const refresh = () => {
            if (!readsAllowed()) {
                if (loadPendingRef.current) {
                    loadScope.supersede()
                    loadPendingRef.current = null
                    lastReadRef.current = null
                    setContextAuthority(false)
                    setSavedSnapshot(true)
                    setLineupLoading(false)
                    setLineupRefreshing(false)
                }
                return
            }
            const day = todayLeague(timezone)
            if (day !== currentDay) return
            else {
                const lastRead = lastReadRef.current
                if (lastRead?.ownerKey === ownerKey && lastRead.generation === sessionGeneration()
                    && lastRead.leagueRevision === leagueRevision && lastRead.date === selectedDateRef.current
                    && lastRead.streamRevision === (leagueId ? leagueSnapshotRevision(leagueId, 'lineup') : null) && Date.now() - lastRead.at < 300_000) return
                invalidateSeasonCache(leagueId)
                invalidateWeekNumberCache()
                void load()
            }
        }
        return onLifecycle(['focus', 'offline', 'visible', 'hidden'], refresh)
    }, [currentDay, load, loadScope, leagueId, ownerKey, leagueRevision, timezone])

    const ownsLineup = dataOwnerKey === ownerKey
    const visibleCtx = ownsLineup ? ctx : null
    const { notices: irNotices, refresh: refreshIrNotices } = useAutoIrNotices({
        leagueId: snapshotScope?.leagueId ?? null,
        seasonId: visibleCtx?.seasonId ?? null,
        ownerKey,
        online,
    })
    const matchingDay = dataDate === selectedDate
    const switchingDay = ownsLineup && !matchingDay && lineupLoading
    const showingPreviousDay = switchingDay && !matchingDay
    const visibleStarters = useMemo(() => ownsLineup && (matchingDay || switchingDay) ? starters : [], [ownsLineup, matchingDay, switchingDay, starters])
    const visibleBench = useMemo(() => ownsLineup && (matchingDay || switchingDay) ? bench : [], [bench, matchingDay, ownsLineup, switchingDay])
    const readOnly = !ownsLineup || !matchingDay || (online && (!contextAuthority || savedSnapshot || lineupLoading || lineupRefreshing || Boolean(lineupError)))
    const savedMatchups = useMemo(() => {
        const teams = weekDays.find((d) => d.date === selectedDate)?.playingTeams ?? []
        const result = new Map<string, { opponent: string; isHome: boolean }>()
        for (let i = 0; i + 1 < teams.length; i += 2) {
            result.set(teams[i], { opponent: teams[i + 1], isHome: true })
            result.set(teams[i + 1], { opponent: teams[i], isHome: false })
        }
        return result
    }, [weekDays, selectedDate])
    const displayedMatchups = readOnly ? savedMatchups : teamMatchups
    const actionOwner = current && visibleCtx && currentLeague ? {
        memberId: current.id,
        leagueId: currentLeague.id,
        seasonId: visibleCtx.seasonId,
        weekNumber: visibleCtx.weekNumber,
        seasonYear: visibleCtx.seasonYear,
    } : null
    const actionContext = readOnly ? null : actionOwner
    const lineupForActions = useMemo(
        () => visibleCtx ? { starters: visibleStarters, bench: visibleBench } : null,
        [visibleBench, visibleCtx, visibleStarters],
    )
    // Home still holds the lineup from before a saved change. Reading it now lets the way back open on the new one.
    const refreshHome = useCallback(async (date: string) => {
        if (!snapshotScope || !readsAllowed()) return
        const home = screenScope('home', snapshotScope.leagueId, snapshotScope.memberId, { date }, snapshotScope.ownerId)
        // This joins the check that the save itself started. If either step fails, Home reads again when it opens.
        await revalidateScreenVersion(home)
        if (readsAllowed() && cachedScreenView(home)?.dirty) await readScreenView(home, { checkVersion: false })
    }, [snapshotScope])
    const reloadLineupForActions = useCallback(async (date: string) => {
        void refreshHome(date).catch(() => undefined)
        await load(date)
    }, [load, refreshHome])

    const {
        canRecover,
        selected,
        setSelected,
        saving,
        sendSlots,
        handleTap,
    } = useLineupActions({
        actionContext,
        actionOwner,
        myLineup: lineupForActions,
        league: currentLeague,
        selectedDate,
        startedTeams,
        reloadLineup: reloadLineupForActions,
    })
    recoverLineup.current = canRecover

    const preselectedKey = requestedPlayerId ? `${ownerKey}:${selectedDate}:${requestedPlayerId}` : null
    const requestedSelection = useMemo(() => {
        if (!requestedPlayerId || !lineupForActions) return null
        const matches = (player: LineupPlayer | null) => player?.playerId === requestedPlayerId
            && (!player.nbaTeam || !startedTeams.has(player.nbaTeam))
        const starter = lineupForActions.starters.findIndex(slot => matches(slot.player))
        if (starter >= 0) return { kind: 'starter' as const, index: starter }
        const bench = lineupForActions.bench.findIndex(matches)
        return bench >= 0 ? { kind: 'bench' as const, index: bench } : null
    }, [requestedPlayerId, lineupForActions, startedTeams])
    const preselectionPending = Boolean(preselectedKey && preselectedKeyRef.current !== preselectedKey && !readOnly && lineupForActions)
    const displayedSelection = preselectionPending && requestedSelection ? requestedSelection : selected

    useEffect(() => {
        if (!preselectionPending || lineupLoading || lineupRefreshing) return
        preselectedKeyRef.current = preselectedKey
        if (requestedSelection) setSelected(requestedSelection)
    }, [preselectedKey, preselectionPending, lineupLoading, lineupRefreshing, requestedSelection, setSelected])

    const targetState = (to: { kind: 'starter' | 'bench'; index: number }) =>
        !readOnly && lineupForActions && currentLeague
            ? getLineupMoveTargetState({
                  lineup: lineupForActions,
                  league: currentLeague,
                  startedTeams,
                  from: displayedSelection,
                  to,
              })
            : null

    const pinDisabled = readOnly || !online || saving || pinSaving || selectedDate < currentDay

    useEffect(() => {
        pinFlowRef.current = false
        pinPendingRef.current = false
        setPinSaving(false)
    }, [ownerKey])

    async function handlePinChange(player: LineupPlayer, pin: LineupPin) {
        if (!actionContext || pinDisabled || pinPendingRef.current || (player.nbaTeam && startedTeams.has(player.nbaTeam))) return
        const date = selectedDate
        const generation = sessionGeneration()
        const identity = ownerKey
        const pinKey = pinScopeKey
        const ticket = loadScope.ticket()
        const isCurrent = () => activeOwnerRef.current === identity && generation === sessionGeneration()
            && readStoredAuthState().session?.user.id === userId
        pinPendingRef.current = true
        pinFlowRef.current = true
        setPinSaving(true)
        setSelected(null)
        setOptimisticPins(previous => ({
            key: pinKey ?? '',
            pins: { ...(previous.key === pinKey ? previous.pins : {}), [player.playerId]: pin },
        }))
        const decision = decide(`save the setting for ${player.displayName}`)
        const release = holdPwaUpdate('lineup pin')
        let pinSaved = false
        const notApplied = () => decision.say('Setting saved', `${player.displayName}’s setting is saved, but your lineup did not update. Open your lineup to check it.`)
        try {
            await sendSlots(decision, `${date}+${player.playerId}:${pin}`, async write => {
                try {
                    await write(() => setLineupPlayerPin(actionContext.leagueId, player.playerId, date, pin))
                    pinSaved = true
                    if (!decision.holds()) { notApplied(); return }
                    await write(() => optimizeLineupDate(actionContext.memberId, actionContext.leagueId, actionContext.seasonId, date))
                    if (!isCurrent()) return
                    void refreshHome(date).catch(() => undefined)
                    void refreshIrNotices()
                    if (selectedDateRef.current === date) await load(date, true)
                } catch (error) {
                    if (!isCurrent() && pinSaved) notApplied()
                    else decision.fail(error, isCurrent())
                    if (isCurrent() && pinSaved && selectedDateRef.current === date) await load(date, true)
                }
            })
        } finally {
            ticket.commit(() => {
                setOptimisticPins(previous => {
                    if (previous.key !== pinKey || !Object.prototype.hasOwnProperty.call(previous.pins, player.playerId)) return previous
                    const pins = { ...previous.pins }
                    delete pins[player.playerId]
                    return { key: previous.key, pins }
                })
            })
            if (isCurrent()) setPinSaving(false)
            pinFlowRef.current = false
            pinPendingRef.current = false
            release()
        }
    }

    async function handleDaySelect(date: string) {
        setSelectedDate(date)
        selectedDateRef.current = date
        setSelected(null)
        await load(date)
    }

    if (!visibleCtx) {
        const emptyMessage = lineupLoading
            ? ''
            : lineupError
              ? 'Could not load lineup.'
              : !snapshotScope && membershipValidated ? 'No active league.' : 'No active lineup yet.'
        return (
            <DeferredContent ready={!lineupLoading} fallback={<LineupFrame inline={inline}>{!inline ? <PageHeader compact title="Lineup" onBack={() => back()} backLabel="Back to lineup" showTitle /> : null}</LineupFrame>}>
            <LineupFrame inline={inline}>
                {!inline ? <PageHeader compact title="Lineup" onBack={() => back()} backLabel="Back to lineup" showTitle /> : null}
                <div className={styles.empty} aria-busy={lineupLoading}>
                    <span className={styles.emptyText}>{emptyMessage}</span>
                    {lineupError ? <span className={styles.emptySubtext}>{lineupError}</span> : null}
                    {lineupError ? (
                        <PressButton
                            className={styles.retryButton}
                            onClick={() => { if (!snapshotScope) void refreshLeague(); else void load() }}
                            aria-label="Retry lineup load"
                        >
                            <span className={styles.retryButtonText}>Try again</span>
                        </PressButton>
                    ) : null}
                </div>
            </LineupFrame>
            </DeferredContent>
        )
    }

    const rosterEmpty = visibleStarters.every((s) => !s.player) && visibleBench.length === 0

    return (
        <DeferredContent ready={(!lineupLoading && matchingDay && gamesReady && (!preselectedKey || preselectedKeyRef.current === preselectedKey || !lineupRefreshing)) || showingPreviousDay || Boolean(lineupError)}
            busy={switchingDay || lineupRefreshing}>
        <LineupFrame inline={inline}>
            {!inline ? <PageHeader
                title={`Week ${visibleCtx.weekNumber} lineup`}
                onBack={() => back()}
                backLabel="Back to lineup" showTitle
                compact
            /> : null}

            {irNotices.length > 0 ? (
                <div className={styles.notices} style={{ marginLeft: padX, marginRight: padX }}>
                    <IrNotices notices={irNotices} />
                </div>
            ) : null}

            {weekDays.length > 0 && (
                <DaySelector timezone={currentLeague?.timezone} days={weekDays} selectedDate={selectedDate} onSelect={handleDaySelect} compact={compactDays} />
            )}

            {showingPreviousDay ? (
                <div className={styles.switchingRow} aria-busy>
                    <span className={styles.switchingText}>Loading lineup…</span>
                </div>
            ) : null}

            {lineupError && online ? (
                <div className={styles.errorBanner}>
                    <span className={styles.errorBannerText}>{lineupError}</span>
                    <PressButton
                        className={styles.errorRetryButton}
                        onClick={() => { void load(selectedDate) }}
                        aria-label="Retry selected lineup day"
                    >
                        <span className={styles.errorRetryButtonText}>Retry</span>
                    </PressButton>
                </div>
            ) : null}

            <LineupBody inline={inline} padX={padX} twoColumn={twoColumn}>
                {rosterEmpty && matchingDay ? (
                    <div className={styles.preDraftHint}>
                        <span className={styles.preDraftHintText}>
                            No players yet — your roster fills as you draft. Draft players to set your Week {visibleCtx.weekNumber} lineup.
                        </span>
                    </div>
                ) : null}
                <div className={twoColumn ? styles.columnsWide : styles.columns}>
                {visibleStarters.length > 0 ? (
                <div className={twoColumn ? styles.columnWide : styles.column}>
                <SectionBand variant="plain" label="Starters" style={FIRST_SECTION_LABEL} />
                <MotionView className={styles.card} preset="rise">
                    {visibleStarters.map((slot, i) => (
                        <StarterRow
                            key={`starter-${i}`}
                            slot={slot}
                            locks={locksFor(slot.player)}
                            index={i}
                            isSelected={displayedSelection?.kind === 'starter' && displayedSelection.index === i}
                            liveTeams={liveTeams}
                            startedTeams={startedTeams}
                            teamMatchups={displayedMatchups}
                            onClick={() => handleTap({ kind: 'starter', index: i })}
                            disabled={readOnly || saving || pinSaving || lineupRefreshing || lineupLoading}
                            pinDisabled={pinDisabled}
                            pin={slot.player ? pinFor(slot.player) : null}
                            pinCompact={pinCompact}
                            onPinChange={handlePinChange}
                            readOnly={readOnly}
                            targetState={targetState({ kind: 'starter', index: i })}
                        />
                    ))}
                </MotionView>
                </div>

                ) : null}
                {(matchingDay || switchingDay) && Math.max(benchSlots, visibleBench.length) > 0 ? (
                <div className={twoColumn ? styles.columnWide : styles.column}>
                <SectionBand variant="plain" label="Bench" />
                <MotionView className={styles.card} preset="rise" delay={90}>
                    {visibleBench.map((player, i) => (
                        <BenchRow
                            key={player.playerId}
                            player={player}
                            locks={locksFor(player)}
                            index={i}
                            isSelected={displayedSelection?.kind === 'bench' && displayedSelection.index === i}
                            liveTeams={liveTeams}
                            startedTeams={startedTeams}
                            teamMatchups={displayedMatchups}
                            onClick={() => handleTap({ kind: 'bench', index: i })}
                            disabled={readOnly || saving || pinSaving || lineupRefreshing || lineupLoading}
                            pinDisabled={pinDisabled}
                            pin={pinFor(player)}
                            pinCompact={pinCompact}
                            onPinChange={handlePinChange}
                            readOnly={readOnly}
                            targetState={targetState({ kind: 'bench', index: i })}
                        />
                    ))}
                    {Array.from({ length: Math.max(0, benchSlots - visibleBench.length) }, (_, i) => {
                        const index = visibleBench.length + i
                        const state = targetState({ kind: 'bench', index })
                        const disabled = readOnly || saving || pinSaving || lineupRefreshing || lineupLoading || state === 'invalid'
                        return (
                            <PressButton
                                key={`empty-${i}`}
                                className={cx(styles.benchRow, index > 0 && styles.divider, state === 'valid' && styles.validTargetRow)}
                                onClick={() => handleTap({ kind: 'bench', index })}
                                disabled={disabled}
                                disabledOpacity={readOnly ? 1 : undefined}
                                aria-label="Empty bench slot"
                                aria-description={state === 'valid' ? 'Move the selected player to the bench' : undefined}
                                aria-disabled={disabled}
                            >
                                <span className={styles.benchEmpty}>Empty bench slot</span>
                            </PressButton>
                        )
                    })}
                </MotionView>
                </div>
                ) : null}
                </div>
                {(matchingDay || switchingDay) && ownsLineup ? ([
                    { label: 'IR', players: reserves.ir, count: limits?.irSlots ?? 0 },
                    { label: 'Taxi', players: reserves.taxi, count: limits?.taxiSlots ?? 0 },
                ].map(({ label, players, count }) => Math.max(count, players.length) > 0 ? (
                    <div key={label} className={styles.view}>
                        <SectionBand variant="plain" label={label} />
                        <div className={styles.card}>
                            {Array.from({ length: Math.max(count, players.length) }, (_, index) => {
                                const player = players[index]
                                return (
                                    <div key={player?.playerId ?? `empty-${index}`} className={styles.view}><div
                                        className={cx(styles.slotRow, index > 0 && styles.divider)}
                                        aria-label={player ? `${label} ${player.displayName}` : `Empty ${label.toLowerCase()} slot`}>
                                        <span className={styles.slotLabel}>{label}</span>
                                        {player ? <PlayerRowContent locks={locksFor(player)} name={player.displayName} nbaId={player.nbaId} team={player.nbaTeam}
                                            positions={player.eligiblePositions} playerId={player.playerId} yearsExp={player.yearsExp} careerGames={player.careerGames}
                                            injuryStatus={player.injuryStatus} /> : <span className={styles.emptySlot}>Empty {label.toLowerCase()} slot</span>}
                                    </div></div>
                                )
                            })}
                        </div>
                    </div>
                ) : null)) : null}
            </LineupBody>
            <ScreenStatusOverlay>
                {readOnly && ((!matchingDay && !lineupLoading) || !online || lineupError) ? (
                    <div className={styles.statusBanner}>
                        <span className={styles.statusBannerText}>{!matchingDay ? 'Lineup unavailable for this day' : !online ? 'Saved lineup · Offline · Changes stay pending' : 'Saved lineup · Refresh failed · Read only'}</span>
                    </div>
                ) : null}
            </ScreenStatusOverlay>

        </LineupFrame>
        </DeferredContent>
    )
}


export default function LineupScreenWithStatus() {
    return <ScreenStatusProvider><LineupEditor /></ScreenStatusProvider>
}
