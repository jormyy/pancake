import { AssetSelectionRow, LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import { assetLockReason, readAssetLocks } from '@/lib/locked-assets'
import { useFacts } from '@/hooks/use-facts'
import { useLimitsStillHold } from '@/hooks/use-limits-still-hold'
import { useScope, type ScopeTicket } from '@/hooks/use-scope'
import { useScreenView } from '@/hooks/use-screen-view'
import { useSending } from '@/hooks/use-sending'
import { isSending } from '@/lib/sending'
import { rosterViewData, type RosterView } from '@/lib/cache/view-types'
import { screenScope } from '@/lib/cache/screen-scope'
import { useLeagueDay } from '@/hooks/use-league-day'
import { leagueTimezone } from '@/lib/league-timezones'
import { resolveLeagueTimezone, todayLeague } from '@/lib/timezone'
import { invalidateScreenView, readScreenView } from '@/lib/cache/screen-cache'
import { isOnline, readsAllowed } from '@/lib/lifecycle'
import { StatCell } from '@/components/ui/StatCell'
import { ListHeader } from '@/components/ui/ListHeader'
import { useScrollRestoration } from '@/lib/scroll-restoration'
import { getRosterProblems } from '@/lib/roster-problems'
import { dropStillApplies, readDropRoster } from '@/lib/roster-drop'
import { useRosterLegality } from '@/hooks/use-roster-legality'
import { IRResolutionModal } from '@/components/IRResolutionModal'
import { PendingMutationBadge } from '@/components/PendingMutationBadge'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { DeferredContent } from '@/components/ui/DeferredContent'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { showAlert, confirmAction } from '@/lib/alert'
import { confirmRosterActivation } from '@/lib/roster-activation-confirm'
import { getErrorMessage, UnconfirmedError } from '@/lib/shared/errors'
import { useLocalSearchParams, useRouter } from '@/lib/navigation'
import { useCallback, useEffect, useState, useMemo, useRef } from 'react'
import { useAuth } from '@/hooks/use-auth'
import { useLeagueContext } from '@/contexts/league-context'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { toggleIR, toggleTaxi, dropPlayer, isIREligible, activateRosterPlayerWithOverflow, RosterPlayer } from '@/lib/roster'
import { TradePickItem } from '@/lib/trades'

import { EMPTY_AVG_MAP, EMPTY_STATS_MAP, RosterAverage } from '@/lib/roster-stats'
import { colors, controlSize, layout, spacing, table, textStyles } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { PressButton } from '@/components/Motion'
import { PageScrollView } from '@/components/ui/PageScrollView'
import { ScrollArea } from '@/components/ui/ScrollArea'
import type { VirtualListRef } from '@/components/ui/VirtualList'
import type { CSSProperties } from 'react'
import styles from './roster.module.css'
import { EmptyState } from '@/components/EmptyState'
import { NoLeagueState } from '@/components/NoLeagueState'
import { Button, ErrorBanner, LoadingState, Page, PageHeader, usePageMetrics } from '@/components/ui'

import { countLabel, formatAvgPoints, formatStat } from '@/lib/format'
import { ROSTER_SLOT_TAG_WIDTH, RosterPickItem, RosterPlayerItem, RosterSectionBand, RosterSlotTag, TaxiPlayerItem } from '@/components/roster/RosterItems'
import { RosterPlayerSheet, type RosterSheetAction } from '@/components/roster/RosterPlayerSheet'
import { getRosterStatusChangeLockMessage } from '@/lib/roster-locks'

import { ClaimsPill } from '@/components/roster/ClaimsPill'
import { RosterTrimBanner } from '@/components/roster/RosterTrimBanner'
import { decide, ROSTER_CHANGED, ROSTER_UNREAD } from '@/lib/decision'
import { activeRosterOverflow } from '@/lib/roster-overflow'
import { ActivationOverflowModal } from '@/components/ActivationOverflowModal'
import { IRSwapModal } from '@/components/IRSwapModal'

import { arrangeActiveRoster, compareRosterBySlot } from '@/lib/roster-slots'
import { useTradeWindow } from '@/hooks/use-trade-window'
import { useDraftRoomLauncher } from '@/hooks/use-draft-room-launcher'
import { partitionRoster, rosterLimits, rosterLocation, sameRosterLimits, type RosterLimits } from '@/lib/roster-capacity'

type RosterSlotSection = 'starters' | 'bench' | 'ir' | 'taxi'
type RosterListItem = (
    | { _isHeader: true; _section: RosterSlotSection | 'picks' }
    | { _isHeader: false; _isEmpty: true; _section: RosterSlotSection; _slotType: string; _emptyIndex: number }
    | (RosterPlayer & { _isHeader: false; _isEmpty: false; _section: RosterSlotSection; _slotType: string })
    | (TradePickItem & { _isHeader: false; _isEmpty: false; _section: 'picks' })
) & { _sectionEnd?: boolean }

function closeSection(items: RosterListItem[]): RosterListItem[] {
    if (items.length === 0) return items
    const last = items[items.length - 1]
    return [...items.slice(0, -1), { ...last, _sectionEnd: true }]
}

const TABLE_STATS = ['FP', 'MIN', 'PTS', 'REB', 'AST', 'STL', 'BLK', '3PM', 'TO', 'GP'] as const
const TABLE_SLOT_W = ROSTER_SLOT_TAG_WIDTH + spacing.md

const TABLE_PLAYER_MIN_W = 220 - (TABLE_SLOT_W - 44)
const TABLE_ACTIONS_W = 128

const TABLE_MIN_WIDTH = TABLE_SLOT_W + TABLE_PLAYER_MIN_W + TABLE_STATS.length * table.statColWidth + TABLE_ACTIONS_W + 2 * spacing.lg

/** The table's column widths, which the layout above also computes from. */
const TABLE_COLUMNS = {
    '--roster-table-slot-width': `${TABLE_SLOT_W}px`,
    '--roster-table-player-min-width': `${TABLE_PLAYER_MIN_W}px`,
    '--roster-table-actions-width': `${TABLE_ACTIONS_W}px`,
} as CSSProperties
const TABLE_HEADER = { paddingInline: spacing.lg }
// The picks rail can leave less than TABLE_MIN_WIDTH. Only the stat columns share the shortfall, equally in headers and rows.
const TABLE_STAT_COLUMN = { width: table.statColWidth, flexShrink: 1 }
/** StatCell's inline style keeps the table cell's type over its highlight. */
const TABLE_STAT = {
    ...TABLE_STAT_COLUMN,
    fontSize: textStyles.tableCell.fontSize,
    lineHeight: `${textStyles.tableCell.lineHeight}px`,
    fontVariant: 'tabular-nums',
    color: textStyles.tableCell.color,
    textAlign: 'right',
} as const

const EMPTY_ROSTER: RosterPlayer[] = []
const EMPTY_PICKS: TradePickItem[] = []

function fmtStat(value?: number | null, integer = false): string {
    if (value != null && integer) return String(Math.round(Number(value)))
    return formatStat(value)
}

function RosterTableHeader() {
    return (
        <ListHeader style={TABLE_HEADER} aria-hidden>
            <span className={styles.headerSlot}>Slot</span>
            <span className={styles.headerPlayer}>Player</span>
            {TABLE_STATS.map((label) => (
                <span key={label} className={styles.headerStat} style={TABLE_STAT_COLUMN}>{label}</span>
            ))}
            <div className={styles.rosterTableActions} />
        </ListHeader>
    )
}

function RosterTablePlayerItem({
    item,
    section,
    slotType,
    avgFpts,
    stats,
    isBusy,
    onClick,
    onLongPress,
    onToggleIR,
    allowIR,
    onToggleTaxi,
    readOnly,
}: {
    item: RosterPlayer
    section: RosterSlotSection
    slotType: string
    avgFpts?: number
    stats?: RosterAverage
    isBusy: boolean
    onClick: (item: RosterPlayer) => void
    onLongPress?: (item: RosterPlayer) => void
    onToggleIR: (item: RosterPlayer) => void
    allowIR: boolean
    onToggleTaxi: (item: RosterPlayer) => void
    readOnly: boolean
}) {
    const locks = readAssetLocks(item)
    const actionDisabled = isBusy || readOnly || locks.length > 0
    const positions = item.players.eligible_positions?.length
        ? item.players.eligible_positions
        : item.players.position
          ? [item.players.position]
          : []
    const canIR = rosterLocation(item) === 'ir' || allowIR && isIREligible(item.players.injury_status)

    return (
        <div className={styles.view}><div className={styles.rosterTableRow}>
            <AssetSelectionRow component={PressButton} locks={locks}
                className={styles.rosterTableOpen}
                onClick={() => onClick(item)}
                onLongPress={onLongPress && !readOnly && !locks.length ? () => onLongPress(item) : undefined}
                disabled={isBusy}
                disabledOpacity={1}
                label={`Open ${item.players.display_name}`}
                aria-disabled={isBusy}
            >
                <div className={styles.rosterTableSlot}><RosterSlotTag slotType={slotType} /></div>
                <div className={styles.rosterTablePlayerCell}>
                    <PlayerRowContent showTags lineupPin={item.lineupPin} name={item.players.display_name} nbaId={item.players.nba_id} team={item.players.nba_team} positions={positions}
                        birthdate={item.players.birthdate} yearsExp={item.players.years_exp} careerGames={item.players.career_regular_season_games} injuryStatus={item.players.injury_status}
                        stats={`${formatAvgPoints(avgFpts)} FP · ${fmtStat(stats?.avg_minutes_played)} MIN`} />
                    <LockedAssetNotice locks={locks} />
                    <PendingMutationBadge rowId={item.players.id} sending={isBusy} />
                </div>
                <StatCell style={TABLE_STAT} value={avgFpts} highlight />
                <StatCell style={TABLE_STAT} value={stats?.avg_minutes_played} />
                <StatCell style={TABLE_STAT} value={stats?.avg_points} />
                <StatCell style={TABLE_STAT} value={stats?.avg_rebounds} />
                <StatCell style={TABLE_STAT} value={stats?.avg_assists} />
                <StatCell style={TABLE_STAT} value={stats?.avg_steals} />
                <StatCell style={TABLE_STAT} value={stats?.avg_blocks} />
                <StatCell style={TABLE_STAT} value={stats?.avg_three_pointers_made} />
                <StatCell style={TABLE_STAT} value={stats?.avg_turnovers} />
                <StatCell style={TABLE_STAT} value={stats?.games_played} integer />
            </AssetSelectionRow>
            <div className={styles.rosterTableActions}>
                {section === 'taxi' ? (
                    <button type="button" className={styles.tableActionButton} onClick={() => onToggleTaxi(item)} disabled={actionDisabled}
                        aria-label={`Activate ${item.players.display_name}`} aria-description={assetLockReason(locks)}>
                        <span className={actionDisabled ? styles.tableActionTextDisabled : styles.tableActionText}>Activate</span>
                    </button>
                ) : canIR ? (
                    <button type="button" className={styles.tableActionButton} onClick={() => onToggleIR(item)} disabled={actionDisabled}
                        aria-label={`${rosterLocation(item) === 'ir' ? 'Activate' : 'Move to IR'} ${item.players.display_name}`} aria-description={assetLockReason(locks)}>
                        <span className={actionDisabled ? styles.tableActionTextDisabled : styles.tableActionText}>{rosterLocation(item) === 'ir' ? 'Activate' : 'IR'}</span>
                    </button>
                ) : null}
                <button type="button" className={styles.moreButton} onClick={() => onClick(item)} disabled={isBusy}
                    aria-label={`More actions for ${item.players.display_name}`}>
                    <MaterialIcons name="more-horiz" size={controlSize.icon.md} color={colors.textSecondary} />
                </button>
            </div>
        </div></div>
    )
}

export default function RosterScreen() {
    const online = useOnlineStatus()
    const onlineRef = useRef(online)
    onlineRef.current = online
    const { push, setParams } = useRouter()
    const { claims: claimsParam } = useLocalSearchParams<{ claims?: string }>()
    const { padX, usableWidth } = usePageMetrics()
    const { user } = useAuth()
    const { current, currentLeague, loading: leagueLoading } = useLeagueContext()
    const leagueId = currentLeague?.id

    const listRef = useRef<VirtualListRef>(null)
    const scrollRestoration = useScrollRestoration(JSON.stringify(['roster', user?.id, current?.id, leagueId]), listRef)
    const [sheetPlayerId, setSheetPlayerId] = useState<string | null>(null)
    const [activationPendingRaw, setActivationPending] = useState<{ rosterPlayerId: string; source: 'ir' | 'taxi'; limits: RosterLimits } | null>(null)
    const [irSwapPendingRaw, setIrSwapPending] = useState<{ injuredRosterPlayerId: string; limits: RosterLimits } | null>(null)
    const ownerIdentity = current?.id && leagueId ? `${current.id}:${leagueId}` : null
    const scope = useScope(ownerIdentity)
    const activeOwnerRef = useRef(ownerIdentity)
    const renderedOwnerRef = useRef(ownerIdentity)
    const actionGenerationRef = useRef(0)
    activeOwnerRef.current = ownerIdentity
    if (renderedOwnerRef.current !== ownerIdentity) {
        renderedOwnerRef.current = ownerIdentity
        actionGenerationRef.current += 1
    }
    const isCurrentAction = useCallback((generation: number, identity: string | null) =>
        actionGenerationRef.current === generation && activeOwnerRef.current === identity, [])

    const [stateOwnerIdentity, setStateOwnerIdentity] = useState(ownerIdentity)
    const ownsActionState = stateOwnerIdentity === ownerIdentity
    const activationPending = ownsActionState ? activationPendingRaw : null
    const irSwapPending = ownsActionState ? irSwapPendingRaw : null

    useEffect(() => {
        activeOwnerRef.current = ownerIdentity
        setSheetPlayerId(null)
        setActivationPending(null)
        setIrSwapPending(null)
        setStateOwnerIdentity(ownerIdentity)
        return () => {
            activeOwnerRef.current = null
            actionGenerationRef.current += 1
        }
    }, [ownerIdentity])

    const timezone = leagueTimezone(leagueId)
    const day = useLeagueDay(timezone)
    // A question, or the lock check before it, can outlive midnight. Yesterday's rows must not change today's roster.
    const dayStillHolds = useCallback(() => {
        if (todayLeague(timezone) === day) return true
        showAlert('Roster changed', 'Check your roster and try again.')
        return false
    }, [timezone, day])
    useEffect(() => {
        setActivationPending(null)
        setIrSwapPending(null)
    }, [day])

    const viewScope = user?.id && current?.id && leagueId ? screenScope('roster', leagueId, current.id, {}, user.id) : null
    const rosterView = useScreenView<RosterView>(viewScope, true, { savedDay: true })
    const refreshRosterView = rosterView.refresh
    // A roster saved on an earlier day can be read and left, but its rows must not decide a change to today's.
    const readOnly = Boolean(rosterView.savedDay)
    const data = useMemo(() => rosterView.data ? rosterViewData(rosterView.data) : null, [rosterView.data])
    const lineupPrefetched = useRef(false)
    // Each visit to a kept Roster prefetches again, as a new page would.
    useEffect(() => () => { lineupPrefetched.current = false }, [])
    useEffect(() => {
        if (!data || lineupPrefetched.current || typeof window === 'undefined' || !user?.id || !current?.id || !leagueId) return
        lineupPrefetched.current = true
        const date = todayLeague(resolveLeagueTimezone(currentLeague?.timezone))
        const run = () => { if (readsAllowed()) void readScreenView(screenScope('lineup', leagueId, current.id, { date }, user.id)).catch(() => {}) }
        const idle = window.requestIdleCallback
        if (typeof idle === 'function') idle(run, { timeout: 2000 })
        else setTimeout(run, 400)
    }, [data, user?.id, current?.id, leagueId, currentLeague?.timezone])
    const { loading, refreshing, error } = rosterView
    const refresh = useCallback(async () => { await refreshRosterView(true) }, [refreshRosterView])
    const load = refresh

    // The shared view also returns other teams' pins. Only the owner's tab should display them.
    const savedRoster = useMemo(() => data?.roster.map(item => item.players.lineupPin === undefined
        ? item : { ...item, lineupPin: item.players.lineupPin }) ?? EMPTY_ROSTER, [data?.roster])
    const picks = useMemo(() => data?.picks ?? EMPTY_PICKS, [data?.picks])
    const limits = useMemo(() => rosterLimits(currentLeague), [currentLeague])
    const memberId = current?.id
    const dropScope = useScope(user?.id, memberId, leagueId, limits)
    const [verified, setVerified] = useState<{
        scope: typeof dropScope
        saved: RosterPlayer[]
        rows: RosterPlayer[] | null
        afterDrop?: boolean
    }>()
    const checked = !readOnly && verified?.scope === dropScope && verified.saved === savedRoster ? verified.rows : undefined
    const roster = checked ?? savedRoster
    const unresolvedDrop = checked === null && verified?.afterDrop === true
    const verifyRoster = useCallback(async (ticket: ScopeTicket, afterDrop = false) => {
        if (!memberId || !leagueId) return null
        const rows = await readDropRoster(memberId, leagueId, savedRoster).catch(() => null)
        ticket.commit(() => setVerified({ scope: dropScope, saved: savedRoster, rows, afterDrop: rows === null && afterDrop }))
        return rows
    }, [memberId, leagueId, savedRoster, dropScope])
    const { target: changing, free, run: send } = useSending(memberId ? `roster:${memberId}` : null, async () => {
        await verifyRoster(dropScope.latest(), true)
        if (viewScope) invalidateScreenView(viewScope)
        await load()
    })
    // A forced screen refresh can join a read started before the drop. Only direct reads supply trim choices.
    const dropRunning = useRef(false)
    useEffect(() => {
        // That drop reads the rows itself, before and after. Any other change may wait in the queue for long.
        if (readOnly || !online || dropRunning.current || checked !== undefined || !getRosterProblems(savedRoster, limits?.rosterSize ?? null).length) return
        void verifyRoster(dropScope.latest())
    }, [readOnly, online, changing, checked, savedRoster, limits, verifyRoster, dropScope])
    const facts = useFacts({ member: memberId, league: leagueId, limits })
    const limitsHold = useLimitsStillHold(limits)
    const limitsStillHold = useCallback((expected: RosterLimits) => dayStillHolds() && limitsHold(expected), [dayStillHolds, limitsHold])
    const activationLimitsStillHold = useCallback((expected: RosterLimits) => {
        if (limitsStillHold(expected)) return true
        setActivationPending(null)
        return false
    }, [limitsStillHold])
    const irSwapLimitsStillHold = useCallback((expected: RosterLimits) => {
        if (limitsStillHold(expected)) return true
        setIrSwapPending(null)
        return false
    }, [limitsStillHold])
    const rosterLegality = useRosterLegality({
        memberId: current?.id,
        leagueId,
        limits,
        allowIR: currentLeague?.status !== 'offseason',
        day,
        onChanged: refresh,
    })
    const pendingClaimCount = data?.claims?.filter((claim) => claim.status === 'pending').length
    const avgMap = useMemo(() => data?.avgMap ?? EMPTY_AVG_MAP, [data?.avgMap])
    const avgStatsMap = useMemo(() => data?.avgStatsMap ?? EMPTY_STATS_MAP, [data?.avgStatsMap])
    const columnWidth = Math.min(usableWidth + 2 * padX, layout.contentMaxWidth) - 2 * padX
    const twoPane = columnWidth >= 1060
    const railWidth = columnWidth >= TABLE_MIN_WIDTH + spacing['2xl'] + layout.railWidth ? layout.railWidth : 280
    const mainWidth = twoPane ? columnWidth - spacing['2xl'] - railWidth : columnWidth
    const showRosterTable = mainWidth >= (twoPane ? 760 : TABLE_MIN_WIDTH)
    const { openDraftRoom } = useDraftRoomLauncher(leagueId, { notifyOnError: true })

    const partitioned = useMemo(() => partitionRoster(roster), [roster])
    const active = useMemo(() => [...partitioned.active].sort(compareRosterBySlot), [partitioned])
    const ir = useMemo(() => [...partitioned.ir].sort(compareRosterBySlot), [partitioned])
    const taxi = useMemo(() => [...partitioned.taxi].sort(compareRosterBySlot), [partitioned])
    const spotSaid = useRef<typeof activationPending>(null)
    const latestPlaces = useRef(partitioned)
    latestPlaces.current = partitioned
    useEffect(() => {
        if (!activationPending || !data || !sameRosterLimits(activationPending.limits, limits)) return
        if (active.length >= activationPending.limits.rosterSize) return
        spotSaid.current = activationPending
        setActivationPending(null)
        showAlert('Roster spot available', 'Choose Activate again without dropping a player.', 'info')
    }, [activationPending, active.length, data, limits])

    const activationRoster = useMemo(() => {
        const toLineupPlayer = (item: RosterPlayer) => ({
            lineupPin: item.lineupPin, assetLocks: item.assetLocks, rosterPlayerId: item.id, playerId: item.players.id, displayName: item.players.display_name,
            position: item.players.position, eligiblePositions: item.players.eligible_positions,
            nbaTeam: item.players.nba_team, injuryStatus: item.players.injury_status, nbaId: item.players.nba_id,
        })
        return { starters: [], bench: active.map(toLineupPlayer), ir: ir.map(toLineupPlayer), taxi: [] }
    }, [active, ir])
    const activationReserveName = activationPending
        ? roster.find(item => item.id === activationPending.rosterPlayerId)?.players.display_name
        : undefined
    const irSwapInjuredPlayer = irSwapPending
        ? active.find(item => item.id === irSwapPending.injuredRosterPlayerId) ?? null
        : null
    const activationSaving = activationPending !== null && isSending(changing, activationPending.rosterPlayerId)
    const irSwapSaving = irSwapPending !== null && isSending(changing, irSwapPending.injuredRosterPlayerId)
    const rosterSize = limits?.rosterSize ?? 0
    const irSlots = limits?.irSlots ?? 0
    const taxiSlots = limits?.taxiSlots ?? 0
    const rosterOverflow = activeRosterOverflow(active.length, limits?.rosterSize ?? null)
    const lineup = useMemo(() => arrangeActiveRoster(active, data?.slotPlan, rosterSize), [active, data?.slotPlan, rosterSize])
    const startersFilled = lineup.starters.filter((row) => row.player).length
    const benchFilled = lineup.bench.filter((row) => row.player).length
    const benchCapacity = Math.max(rosterSize - lineup.starters.length, 0)

    const listData = useMemo<RosterListItem[]>(() => {

        const result: RosterListItem[] = []
        const slotSection = (section: RosterSlotSection, rows: { slotType: string; player: RosterPlayer | null }[]) => {
            if (rows.length === 0) return
            const items: RosterListItem[] = [{ _isHeader: true, _section: section }]
            rows.forEach(({ slotType, player }, index) => items.push(player
                ? { ...player, _isHeader: false, _isEmpty: false, _section: section, _slotType: slotType }
                : { _isHeader: false, _isEmpty: true, _section: section, _slotType: slotType, _emptyIndex: index }))
            result.push(...closeSection(items))
        }
        const reserveRows = (slotType: string, players: RosterPlayer[], slots: number) =>
            Array.from({ length: Math.max(players.length, slots) }, (_, index) => ({ slotType, player: players[index] ?? null }))
        slotSection('starters', lineup.starters)
        slotSection('bench', lineup.bench)
        slotSection('ir', reserveRows('IR', ir, irSlots))
        slotSection('taxi', reserveRows('TX', taxi, taxiSlots))

        if (!twoPane) {
            result.push(...closeSection([
                { _isHeader: true, _section: 'picks' },
                ...picks.map((p) => ({ ...p, _isHeader: false as const, _isEmpty: false as const, _section: 'picks' as const })),
            ]))
        }
        return result
    }, [lineup, ir, taxi, picks, irSlots, taxiSlots, twoPane])

    useEffect(() => {
        if (claimsParam !== '1' || loading) return
        setParams({ claims: undefined })
        push('/players?section=waivers')
    }, [claimsParam, loading, push, setParams])

    const statusChangeAllowed = useCallback(async (item: RosterPlayer, expected: RosterLimits, ticket: ScopeTicket) => {
        try {
            const lockMessage = onlineRef.current ? await getRosterStatusChangeLockMessage(item) : null
            if (!ticket.live() || !limitsStillHold(expected)) return false
            if (!lockMessage) return true
            showAlert('Roster locked', lockMessage)
        } catch (error) {
            if (ticket.live()) showAlert('Error', getErrorMessage(error))
        }
        return false
    }, [limitsStillHold])

    const handleToggleIR = useCallback(async (item: RosterPlayer) => {
        const generation = actionGenerationRef.current
        const identity = ownerIdentity
        if (!identity || !limits) return
        const name = item.players.display_name
        const toIR = rosterLocation(item) !== 'ir'
        const decision = decide(toIR ? `move ${name} to IR` : `activate ${name}`, facts.ticket())
        const needs = { place: toIR && rosterOverflow > 0 }
        if (!free(decision, item.id, needs)) return
        // A second tap replaces the first while its lock check runs, so it asks once.
        const ticket = scope.latest()
        if (!await statusChangeAllowed(item, limits, ticket) || !isCurrentAction(generation, identity)) return

        if (toIR) {
            if (currentLeague?.status === 'offseason') return
            if (!isIREligible(item.players.injury_status)) {
                showAlert('Not IR Eligible', 'Only players with Out or IR designations can be placed on IR.')
                return
            }
            const currentIR = partitioned.ir.length
            if (currentIR === limits.irSlots && limits.irSlots > 0) {
                if (partitioned.active.length > limits.rosterSize) {
                    showAlert('Active roster over limit', 'Drop a player before swapping with an IR player.')
                    return
                }
                ticket.commit(() => setIrSwapPending({ injuredRosterPlayerId: item.id, limits }))
                return
            }
            if (currentIR >= limits.irSlots) {
                showAlert('IR Full', `You only have ${countLabel(limits.irSlots, 'IR slot')}.`)
                return
            }
        } else {
            const activeCount = partitioned.active.length
            if (activeCount >= limits.rosterSize) {
                setActivationPending({ rosterPlayerId: item.id, source: 'ir', limits })
                return
            }
        }

        const title = toIR ? 'Move to IR?' : 'Activate from IR?'
        const message = toIR ? `Move ${name} to the injured reserve slot?` : `Move ${name} back to your active roster?`
        confirmAction(title, message, () => send(decision, item.id, async write => {
            if (!decision.stands() || !limitsStillHold(limits)) return
            try {
                await write(() => toggleIR(item.id, toIR))
                if (isCurrentAction(generation, identity)) await load()
            } catch (e) {
                decision.fail(e, isCurrentAction(generation, identity))
            }
        }, needs))
    }, [ownerIdentity, scope, facts, currentLeague, limits, rosterOverflow, partitioned, load, isCurrentAction, limitsStillHold, statusChangeAllowed, free, send])

    const handleToggleTaxi = useCallback(async (item: RosterPlayer) => {
        const generation = actionGenerationRef.current
        const identity = ownerIdentity
        if (!identity || !limits) return
        const decision = decide(`activate ${item.players.display_name}`, facts.ticket())
        if (!free(decision, item.id)) return
        if (!await statusChangeAllowed(item, limits, scope.latest()) || !isCurrentAction(generation, identity)) return

        if (rosterLocation(item) !== 'taxi') return
        const activeCount = partitioned.active.length
        if (activeCount >= limits.rosterSize) {
            setActivationPending({ rosterPlayerId: item.id, source: 'taxi', limits })
            return
        }
        confirmRosterActivation({ source: 'taxi', reserveName: item.players.display_name }, () => send(decision, item.id, async write => {
            if (!decision.stands() || !limitsStillHold(limits)) return
            try {
                await write(() => toggleTaxi(item.id, false))
                if (isCurrentAction(generation, identity)) await load()
            } catch (e) {
                decision.fail(e, isCurrentAction(generation, identity))
            }
        }))
    }, [ownerIdentity, scope, facts, limits, partitioned, load, isCurrentAction, limitsStillHold, statusChangeAllowed, free, send])

    function resolveActivationOverflow(freeRosterPlayerId: string, freeAction: 'drop' | 'ir') {
        const generation = actionGenerationRef.current
        const identity = ownerIdentity
        if (!identity || !memberId || !leagueId || !activationPending) return
        const pending = activationPending
        const here = () => isCurrentAction(generation, identity)
        // The confirmation and the lock read can each outlive the roster that prompted the drop.
        // A hidden page stops following its roster, so after leaving the rows come from a new read.
        const currentChoice = (read?: RosterPlayer[]) => {
            if (!dayStillHolds()) return null
            if (!(read ? isOnline() : onlineRef.current)) {
                showAlert('Offline', 'Check your connection before changing roster places.')
                return null
            }
            if (!activationLimitsStillHold(pending.limits)) return null
            const places = read ? partitionRoster(read) : latestPlaces.current
            if (places.active.length < pending.limits.rosterSize) {
                if (spotSaid.current !== pending) showAlert('Roster spot available', 'Nothing was sent. Choose Activate again without dropping a player.', 'info')
                return null
            }
            const reserve = places[pending.source].find(item => item.id === pending.rosterPlayerId)
            const chosen = places.active.find(item => item.id === freeRosterPlayerId)
            if (!reserve || !chosen) {
                setActivationPending(null)
                showAlert('Roster changed', 'Check your roster and try again.')
                return null
            }
            const reason = assetLockReason([...readAssetLocks(reserve), ...readAssetLocks(chosen)])
            if (reason) {
                showAlert('Roster locked', reason)
                return null
            }
            return { reserve, chosen }
        }
        const choice = currentChoice()
        if (!choice) return
        const { reserve, chosen } = choice
        const freeing = { name: chosen.players.display_name, action: freeAction }
        const decision = decide(`${freeAction === 'drop' ? `drop ${freeing.name}` : `move ${freeing.name} to IR`} and activate ${reserve.players.display_name}`, facts.ticket())
        const target = `${reserve.id}+${chosen.id}`
        const needs = { place: true }
        if (!free(decision, target, needs)) return
        confirmRosterActivation({ source: pending.source, reserveName: reserve.players.display_name, freeing }, async () => {
            if (!decision.stands() || (here() && !currentChoice())) return
            const opened = scope.ticket(here)
            const waiting = await send(decision, target, async write => {
                try {
                    const lockMessage = await getRosterStatusChangeLockMessage(chosen)
                    const read = here() ? undefined : await readDropRoster(memberId, leagueId, roster)
                    if (!decision.stands() || !currentChoice(read)) return
                    if (lockMessage) {
                        showAlert('Roster locked', lockMessage)
                        return
                    }
                    await write(() => activateRosterPlayerWithOverflow(reserve.id, pending.source, chosen.id, freeAction))
                    if (!here()) return
                    setActivationPending(null)
                    await load()
                } catch (error) {
                    decision.fail(error, here())
                    if (error instanceof UnconfirmedError) opened.commit(() => setActivationPending(null))
                }
            }, needs)
            if (waiting) opened.commit(() => setActivationPending(null))
        })
    }

    function resolveIRSwap(irRosterPlayerId: string) {
        if (!onlineRef.current) {
            showAlert('Offline', 'Check your connection before changing roster places.')
            return
        }
        const generation = actionGenerationRef.current
        const identity = ownerIdentity
        if (!identity || !irSwapPending || !isCurrentAction(generation, identity)) return
        const ticket = scope.ticket()
        const expectedLimits = irSwapPending.limits
        if (!irSwapLimitsStillHold(expectedLimits)) return
        const injured = active.find(item => item.id === irSwapPending.injuredRosterPlayerId)
        const irPlayer = ir.find(item => item.id === irRosterPlayerId)
        if (!injured || !irPlayer) return
        const decision = decide(`move ${injured.players.display_name} to IR and activate ${irPlayer.players.display_name}`, facts.ticket())
        const target = `${injured.id}+${irPlayer.id}`
        if (!free(decision, target)) return
        confirmRosterActivation({
            source: 'ir',
            reserveName: irPlayer.players.display_name,
            freeing: { name: injured.players.display_name, action: 'ir' },
        }, async () => {
            if (!decision.stands() || !irSwapLimitsStillHold(expectedLimits)) return
            const waiting = await send(decision, target, async write => {
                try {
                    const lockMessage = onlineRef.current
                        ? (await getRosterStatusChangeLockMessage(injured)) ?? (await getRosterStatusChangeLockMessage(irPlayer))
                        : null
                    if (!decision.stands() || !irSwapLimitsStillHold(expectedLimits)) return
                    if (lockMessage) {
                        showAlert('Roster locked', lockMessage)
                        return
                    }
                    await write(() => activateRosterPlayerWithOverflow(irPlayer.id, 'ir', injured.id, 'ir'))
                    if (!ticket.live() || !isCurrentAction(generation, identity)) return
                    ticket.commit(() => setIrSwapPending(null))
                    await load()
                } catch (error) {
                    decision.fail(error, ticket.live() && isCurrentAction(generation, identity))
                    if (error instanceof UnconfirmedError) ticket.commit(() => setIrSwapPending(null))
                }
            })
            if (waiting) ticket.commit(() => setIrSwapPending(null))
        })
    }

    const handleDropPrompt = useCallback(async (item: RosterPlayer, reason: 'voluntary' | 'trim' = 'voluntary') => {
        const generation = actionGenerationRef.current
        const identity = ownerIdentity
        if (!identity || !isCurrentAction(generation, identity)) return
        const decision = decide(`drop ${item.players.display_name}`, facts.ticket())
        const needs = { place: reason === 'trim' || rosterOverflow > 0 }
        if (!free(decision, item.id, needs)) return
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            showAlert('Offline', 'Connect to the internet to drop a player.')
            return
        }
        if (!dayStillHolds()) return
        scope.supersede()
        const ticket = dropScope.latest(() => isCurrentAction(generation, identity) && todayLeague(timezone) === day)
        const applies = (rows: RosterPlayer[] | null) => rows && dropStillApplies(rows, limits?.rosterSize ?? null, item, reason)
        if (reason === 'trim' || checked === null) {
            const rows = await verifyRoster(ticket)
            if (!ticket.live() || !applies(rows)) return
        }
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate([50])
        const confirmedLimits = facts.ticket('limits')
        confirmAction(
            `Drop ${item.players.display_name}?`,
            'They will stay on waivers until the first league-local midnight after 48 hours.',
            () => send(decision, item.id, async write => {
                if (!decision.stands() || !dayStillHolds()) return
                dropRunning.current = true
                try {
                    const before = await verifyRoster(ticket)
                    if (!decision.stands() || !dayStillHolds()) return
                    if (!confirmedLimits.same() || !applies(before)) { decision.stop(before ? ROSTER_CHANGED : ROSTER_UNREAD); return }
                    let failure: unknown
                    try { await write(() => dropPlayer(item.id)) } catch (error) { failure = error }
                    if (failure === undefined && !isCurrentAction(generation, identity)) return
                    // A reply can be lost after the drop was saved.
                    const after = await verifyRoster(ticket, true)
                    const here = ticket.live()
                    if (failure !== undefined && (after ? after.some(row => row.id === item.id) : !here)) decision.fail(failure, here)
                    if (isCurrentAction(generation, identity)) await load()
                } catch (error) {
                    decision.fail(error, ticket.live())
                } finally {
                    dropRunning.current = false
                }
            }, needs),
            'Drop',
        )
    }, [ownerIdentity, isCurrentAction, dayStillHolds, timezone, day, facts, scope, dropScope, limits, rosterOverflow, checked, verifyRoster, load, free, send])

    const handleOpenRosterPlayer = useCallback((item: RosterPlayer) => {
        setSheetPlayerId(item.id)
    }, [])

    // An open sheet follows its row, so today's reply cannot leave it offering yesterday's choices.
    const sheetPlayer = ownsActionState ? roster.find(item => item.id === sheetPlayerId) ?? null : null
    const { tradingClosed } = useTradeWindow(currentLeague, sheetPlayer ? current?.id : undefined)
    const sheetActions = useMemo<RosterSheetAction[]>(() => {
        if (!sheetPlayer) return []
        const item = sheetPlayer
        const name = item.players.display_name

        const run = (action: () => void) => () => {
            setSheetPlayerId(null)
            action()
        }
        const actions: RosterSheetAction[] = [{
            key: 'page',
            label: 'Player page',
            icon: 'person',
            'aria-label': `View ${name} player page`,
            onClick: run(() => push(`/player/${item.players.id}`)),
        }]
        if (rosterLocation(item) === 'active' && rosterOverflow === 0) {
            actions.push({
                key: 'lineup',
                label: 'Move in lineup',
                icon: 'swap-vert',
                'aria-label': `Move ${name} in lineup`,
                onClick: run(() => push(`/(modals)/lineup?playerId=${encodeURIComponent(item.players.id)}`)),
            })
        }
        if (!readOnly && rosterLocation(item) === 'taxi') {
            actions.push({ key: 'taxi', label: 'Activate from taxi squad', icon: 'arrow-upward', disabled: isSending(changing, item.id), onClick: run(() => { void handleToggleTaxi(item) }) })
        } else if (!readOnly) {
            if (rosterLocation(item) === 'ir' || currentLeague?.status !== 'offseason' && isIREligible(item.players.injury_status)) {
                actions.push({
                    key: 'ir',
                    label: rosterLocation(item) === 'ir' ? 'Activate from IR' : 'Move to IR',
                    icon: 'local-hospital',
                    disabled: isSending(changing, item.id),
                    onClick: run(() => { void handleToggleIR(item) }),
                })
            }
        }
        if (!tradingClosed) {
            actions.push({ key: 'trade', label: 'Propose a trade', icon: 'swap-horiz', onClick: run(() => push('/(modals)/propose-trade')) })
        }
        if (!readOnly) actions.push({
            key: 'drop',
            disabled: isSending(changing, item.id),
            label: 'Drop player',
            icon: 'person-remove',
            tone: 'danger',
            'aria-label': `Drop ${name}`,
            onClick: run(() => handleDropPrompt(item)),
        })
        return actions
    }, [sheetPlayer, changing, readOnly, push, rosterOverflow, currentLeague, tradingClosed, handleToggleIR, handleToggleTaxi, handleDropPrompt])

    const renderRosterContent = useCallback((item: RosterListItem) => {
        if (item._isHeader) {
            if (item._section === 'starters' || item._section === 'bench') {
                const starters = item._section === 'starters'
                return (
                    <>
                        <RosterSectionBand
                            label={starters ? 'Starters' : 'Bench'}
                            tone={starters ? 'starters' : 'default'}
                            detail={<span className={styles.bandHint}>
                                {starters ? `${startersFilled}/${lineup.starters.length}${readOnly ? '' : ' · today'}` : `${benchFilled}/${benchCapacity}`}
                            </span>}
                        />
                        {showRosterTable && (starters || lineup.starters.length === 0) ? <RosterTableHeader /> : null}
                    </>
                )
            }
            if (item._section === 'taxi') {
                return <RosterSectionBand label="Taxi squad" tone="taxi" detail={<span className={styles.bandHint}>{taxi.length}/{taxiSlots}</span>} />
            }
            if (item._section === 'ir') {
                return <RosterSectionBand label="Injured reserve" detail={<span className={styles.bandHint}>{ir.length}/{irSlots}</span>} />
            }
            return <RosterSectionBand label="Draft picks" />
        }
        if (item._isEmpty) {
            return (
                <div className={showRosterTable ? styles.emptySlot : styles.emptySlotPhone}>
                    <RosterSlotTag slotType={item._slotType} />
                    <span className={styles.emptySlotText}>
                        {item._section === 'ir' ? 'Empty IR slot'
                            : item._section === 'taxi' ? 'Empty taxi slot'
                                : item._section === 'bench' ? 'Empty bench slot'
                                    : `Empty ${item._slotType} slot`}
                    </span>
                </div>
            )
        }
        if (item._section === 'picks') {
            return (
                <RosterPickItem
                    pick={item as TradePickItem}
                    myTeamName={current?.team_name ?? ''}
                />
            )
        }
        if (item._section === 'taxi') {
            if (showRosterTable) {
                const taxiItem = item as RosterPlayer
                return (
                    <RosterTablePlayerItem
                        item={taxiItem}
                        section="taxi"
                        slotType="TX"
                        avgFpts={avgMap.get(taxiItem.players.id)}
                        stats={avgStatsMap.get(taxiItem.players.id)}
                        isBusy={isSending(changing, taxiItem.id)}
                        onClick={handleOpenRosterPlayer}
                        onToggleIR={handleToggleIR}
                    allowIR={currentLeague?.status !== 'offseason'}
                        onToggleTaxi={handleToggleTaxi}
                        readOnly={readOnly}
                    />
                )
            }
            return (
                <TaxiPlayerItem
                    item={item as RosterPlayer}
                    busy={isSending(changing, item.id)}
                    avgFpts={avgMap.get((item as RosterPlayer).players.id)}
                    avgMinutes={avgStatsMap.get((item as RosterPlayer).players.id)?.avg_minutes_played}
                    onClick={handleOpenRosterPlayer}
                    onToggleTaxi={handleToggleTaxi}
                    readOnly={readOnly}
                />
            )
        }
        const rosterItem = item as RosterPlayer
        if (showRosterTable) {
            return (
                <RosterTablePlayerItem
                    item={rosterItem}
                    section={item._section}
                    slotType={item._slotType}
                    avgFpts={avgMap.get(rosterItem.players.id)}
                    stats={avgStatsMap.get(rosterItem.players.id)}
                    isBusy={isSending(changing, rosterItem.id)}
                    onClick={handleOpenRosterPlayer}
                    onLongPress={handleDropPrompt}
                    onToggleIR={handleToggleIR}
                    allowIR={currentLeague?.status !== 'offseason'}
                    onToggleTaxi={handleToggleTaxi}
                    readOnly={readOnly}
                />
            )
        }
        return (
            <RosterPlayerItem
                item={rosterItem}
                slotType={item._slotType}
                busy={isSending(changing, rosterItem.id)}
                avgFpts={avgMap.get(rosterItem.players.id)}
                avgMinutes={avgStatsMap.get(rosterItem.players.id)?.avg_minutes_played}
                onClick={handleOpenRosterPlayer}
                onLongPress={handleDropPrompt}
                onToggleIR={handleToggleIR}
                allowIR={currentLeague?.status !== 'offseason'}
                readOnly={readOnly}
            />
        )
    }, [
        showRosterTable, avgMap, avgStatsMap, taxi, taxiSlots, ir.length, irSlots, lineup.starters.length,
        startersFilled, benchFilled, benchCapacity, readOnly,
        changing,
        currentLeague?.status, current, handleOpenRosterPlayer,
        handleToggleIR, handleToggleTaxi, handleDropPrompt,
    ])

    const renderRosterItem = useCallback((item: RosterListItem) => (
        <div
            key={item._isHeader ? `header-${item._section}`
                : item._isEmpty ? `empty-${item._section}-${item._emptyIndex}`
                : ('pickId' in item ? item.pickId : item.id)}
            className={cx(
                styles.cardSlice,
                item._isHeader && styles.cardTop,
                item._sectionEnd ? styles.cardBottom : !item._isHeader && styles.rowDivider,
            )}
        >
            {renderRosterContent(item)}
        </div>
    ), [renderRosterContent])

    if (!current) {
        if (leagueLoading) {
            return <Page title="Roster"><LoadingState /></Page>
        }
        return <NoLeagueState />
    }

    const sideCards = (
        <>
            <div className={cx(styles.cardSlice, styles.cardTop, picks.length === 0 && styles.cardBottom)}>
                <RosterSectionBand label="Draft picks" />
            </div>
            {picks.map((pick, index) => (
                <div
                    key={pick.pickId}
                    className={cx(styles.cardSlice, index === picks.length - 1 ? styles.cardBottom : styles.rowDivider)}
                >
                    <RosterPickItem pick={pick} myTeamName={current.team_name ?? ''} />
                </div>
            ))}
        </>
    )

    return (
        <Page title="Roster">
            <PageHeader
                tabs={(
                    <div className={styles.summary}>
                        <span className={cx(styles.summaryText, !data && styles.summaryPending)} aria-busy={!data}>
                            {data && !unresolvedDrop ? `${active.length}/${limits?.rosterSize ?? '—'} active · ${ir.length}/${limits?.irSlots ?? '—'} IR · ${taxi.length}/${limits?.taxiSlots ?? '—'} taxi` : ''}
                        </span>
                        <div className={styles.headerActions}>
                            {roster.length > 0 ? (
                                <Button
                                    size="inline"
                                    variant="outline"
                                    title="Edit lineup"
                                    onClick={() => push('/(modals)/lineup')}
                                    aria-label="Edit lineup and pins"
                                />
                            ) : null}
                            <ClaimsPill count={pendingClaimCount} />
                        </div>
                    </div>
                )}
            />

            {error || checked === null ? (
                <ErrorBanner message="Failed to load roster. Tap to retry." onRetry={() => {
                    if (checked === null) void verifyRoster(dropScope.latest(), unresolvedDrop)
                    void refresh()
                }} />
            ) : null}

            <RosterTrimBanner
                players={active}
                problems={checked ? getRosterProblems(roster, limits?.rosterSize ?? null) : []}
                onActivate={player => { if (rosterLocation(player) === 'taxi') void handleToggleTaxi(player); else void handleToggleIR(player) }}
                excess={checked ? rosterOverflow : 0}
                irAvailable={ir.length < irSlots}
                busyId={changing}
                onDrop={item => { void handleDropPrompt(item, 'trim') }}
                dropDisabled={false}
                onMoveToIR={(player) => { void rosterLegality.modalProps.onMoveToIR(player) }}
            />

            <DeferredContent ready={data != null} busy={loading || refreshing} fallback={<LoadingState />}>
            {roster.length === 0 && loading ? <LoadingState /> : (
                <div className={twoPane ? styles.bodyTwoPane : styles.body} style={{ ...TABLE_COLUMNS, paddingLeft: twoPane ? padX : spacing.none, paddingRight: twoPane ? padX : spacing.none }}>
                    <div className={styles.main}>
                        <PageScrollView
                            ref={listRef}
                            onScroll={scrollRestoration.onScroll}
                            onViewportResize={scrollRestoration.onViewportResize}
                            onContentResize={scrollRestoration.onContentResize}
                            contentClassName={styles.listContent}
                            contentStyle={{ paddingInline: twoPane ? spacing.none : padX }}
                        >
                            {roster.length === 0 ? (
                                <EmptyState
                                    fullScreen={false}
                                    framed
                                    icon="groups"
                                    message="Your roster is empty"
                                    description={currentLeague?.status === 'drafting'
                                        ? 'Your roster fills up as you draft. The auction is live now.'
                                        : 'Players you draft, add, or trade for show up here.'}
                                    actionLabel={currentLeague?.status === 'drafting' ? 'Go to Draft Room' : 'Browse Players'}
                                    onAction={() => {
                                        if (currentLeague?.status === 'drafting') void openDraftRoom()
                                        else push('/players')
                                    }}
                                />
                            ) : null}
                            {listData.map(item => unresolvedDrop && item._section !== 'picks' ? null : renderRosterItem(item))}
                        </PageScrollView>
                    </div>
                    {twoPane ? (
                        <ScrollArea className={styles.rail} style={{ width: railWidth, flexGrow: 0, flexShrink: 0 }} contentClassName={styles.listContent}>
                            {sideCards}
                        </ScrollArea>
                    ) : null}
                </div>
            )}

            </DeferredContent>

            <RosterPlayerSheet
                player={sheetPlayer}
                avgFpts={sheetPlayer ? avgMap.get(sheetPlayer.players.id) : undefined}
                stats={sheetPlayer ? avgStatsMap.get(sheetPlayer.players.id) : undefined}
                actions={sheetActions}
                onClose={() => setSheetPlayerId(null)}
            />

            {rosterLegality.modalProps.visible && !readOnly ? <IRResolutionModal {...rosterLegality.modalProps} /> : null}
            <ActivationOverflowModal
                pending={readOnly ? null : activationPending}
                myLineup={activationRoster}
                irSlots={irSlots}
                rosterSize={rosterSize}
                reserveName={activationReserveName}
                allowIR={currentLeague?.status !== 'offseason'}
                saving={activationSaving}
                onDrop={id => resolveActivationOverflow(id, 'drop')}
                onMoveToIR={id => resolveActivationOverflow(id, 'ir')}
                onCancel={() => { if (!activationSaving) setActivationPending(null) }}
            />
            <IRSwapModal
                injuredPlayer={readOnly ? null : irSwapInjuredPlayer}
                irPlayers={ir}
                irSlots={irSlots}
                saving={irSwapSaving}
                onSwap={resolveIRSwap}
                onCancel={() => { if (!irSwapSaving) setIrSwapPending(null) }}
            />
        </Page>
    )
}
