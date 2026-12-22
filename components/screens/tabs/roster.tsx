import { assetLockReason, readAssetLocks } from '@/lib/locked-assets'
import { useScope } from '@/hooks/use-scope'
import { useScreenView } from '@/hooks/use-screen-view'
import { rosterViewData, type RosterView } from '@/lib/cache/view-types'
import { screenScope } from '@/lib/cache/screen-scope'
import { resolveLeagueTimezone, todayLeague } from '@/lib/timezone'
import { readScreenView } from '@/lib/cache/screen-cache'
import { readsAllowed } from '@/lib/lifecycle'
import { StatCell } from '@/components/ui/StatCell'
import { ListHeader } from '@/components/ui/ListHeader'
import { useScrollRestoration } from '@/lib/scroll-restoration'
import { getRosterProblems } from '@/lib/roster-problems'
import { useRosterLegality } from '@/hooks/use-roster-legality'
import { IRResolutionModal } from '@/components/IRResolutionModal'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { DeferredContent } from '@/components/ui/DeferredContent'
import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import {
    View,
    Text,
    Pressable,
    ScrollView,
    StyleSheet,
} from 'react-native'
import { showAlert, confirmAction } from '@/lib/alert'
import { confirmRosterActivation } from '@/lib/roster-activation-confirm'
import { getErrorMessage } from '@/lib/shared/errors'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useCallback, useEffect, useState, useMemo, useRef } from 'react'
import * as Haptics from 'expo-haptics'
import { useAuth } from '@/hooks/use-auth'
import { useLeagueContext } from '@/contexts/league-context'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { toggleIR, toggleTaxi, dropPlayer, isIREligible, activateRosterPlayerWithOverflow, RosterPlayer } from '@/lib/roster'
import { TradePickItem } from '@/lib/trades'

import { cancelWaiverClaim, claimEditChangesRosterCapacity, editWaiverClaim, reorderWaiverClaim, WaiverClaim, type WaiverClaimEdit } from '@/lib/waivers'
import { EMPTY_AVG_MAP, EMPTY_STATS_MAP, RosterAverage } from '@/lib/roster-stats'
import { colors, controlSize, fontWeight, layout, radii, spacing, table, textStyles, typeScale } from '@/constants/tokens'
import { EmptyState } from '@/components/EmptyState'
import { NoLeagueState } from '@/components/NoLeagueState'
import { Button, ErrorBanner, LoadingState, Page, PageHeader, usePageMetrics } from '@/components/ui'

import { countLabel, formatAvgPoints, formatStat } from '@/lib/format'
import { ROSTER_SLOT_TAG_WIDTH, RosterClaimItem, RosterPickItem, RosterPlayerItem, RosterSectionBand, RosterSlotTag, TaxiPlayerItem } from '@/components/roster/RosterItems'
import { RosterPlayerSheet, type RosterSheetAction } from '@/components/roster/RosterPlayerSheet'
import { getRosterStatusChangeLockMessage } from '@/lib/roster-locks'

import { ClaimsPill } from '@/components/roster/ClaimsPill'
import { RosterTrimBanner } from '@/components/roster/RosterTrimBanner'
import { activeRosterOverflow, createRosterRecoveryRunner } from '@/lib/roster-overflow'
import { ActivationOverflowModal } from '@/components/ActivationOverflowModal'
import { IRSwapModal } from '@/components/IRSwapModal'

import { arrangeActiveRoster, compareRosterBySlot } from '@/lib/roster-slots'
import { isTradingClosed } from '@/lib/league'
import { useDraftRoomLauncher } from '@/hooks/use-draft-room-launcher'
import { partitionRoster, rosterLimits, rosterLocation, sameRosterLimits, staleRosterLimitsNotice, type RosterLimits } from '@/lib/roster-capacity'

type RosterSlotSection = 'starters' | 'bench' | 'ir' | 'taxi'
type RosterListItem = (
    | { _isHeader: true; _section: string }
    | { _isHeader: false; _isEmpty: true; _section: RosterSlotSection; _slotType: string; _emptyIndex: number }
    | (RosterPlayer & { _isHeader: false; _isEmpty: false; _section: RosterSlotSection; _slotType: string })
    | (TradePickItem & { _isHeader: false; _isEmpty: false; _section: 'picks' })
    | (WaiverClaim & { _isHeader: false; _isEmpty: false; _section: 'claims' })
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

const EMPTY_ROSTER: RosterPlayer[] = []
const EMPTY_PICKS: TradePickItem[] = []
const EMPTY_CLAIMS: WaiverClaim[] = []

function fmtStat(value?: number | null, integer = false): string {
    if (value != null && integer) return String(Math.round(Number(value)))
    return formatStat(value)
}

function RosterTableHeader() {
    return (
        <ListHeader style={styles.rosterTableHeader} aria-hidden>
            <Text style={[styles.headerCell, styles.rosterTableSlot]}>Slot</Text>
            <Text style={[styles.headerCell, styles.rosterTablePlayer]}>Player</Text>
            {TABLE_STATS.map((label) => (
                <Text key={label} style={[styles.headerCell, styles.rosterTableStat]}>{label}</Text>
            ))}
            <View style={styles.rosterTableActions} />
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
    onPress,
    onLongPress,
    onToggleIR,
    allowIR,
    onToggleTaxi,
}: {
    item: RosterPlayer
    section: RosterSlotSection
    slotType: string
    avgFpts?: number
    stats?: RosterAverage
    isBusy: boolean
    onPress: (item: RosterPlayer) => void
    onLongPress?: (item: RosterPlayer) => void
    onToggleIR: (item: RosterPlayer) => void
    allowIR: boolean
    onToggleTaxi: (item: RosterPlayer) => void
}) {
    const locks = readAssetLocks(item)
    const actionDisabled = isBusy || locks.length > 0
    const positions = item.players.eligible_positions?.length
        ? item.players.eligible_positions
        : item.players.position
          ? [item.players.position]
          : []
    const canIR = rosterLocation(item) === 'ir' || allowIR && isIREligible(item.players.injury_status)

    return (
        <View><View style={styles.rosterTableRow}>
            <Pressable
                style={styles.rosterTableOpen}
                onPress={() => onPress(item)}
                onLongPress={onLongPress && !locks.length ? () => onLongPress(item) : undefined}
                disabled={isBusy}
                accessibilityRole="button"
                accessibilityLabel={`Open ${item.players.display_name}`}
                accessibilityState={{ disabled: isBusy }}
            >
                <View style={styles.rosterTableSlot}><RosterSlotTag slotType={slotType} /></View>
                <View style={styles.rosterTablePlayerCell}>
                    <PlayerRowContent showTags lineupPin={item.lineupPin} locks={locks} name={item.players.display_name} nbaId={item.players.nba_id} team={item.players.nba_team} positions={positions}
                        birthdate={item.players.birthdate} yearsExp={item.players.years_exp} careerGames={item.players.career_regular_season_games} injuryStatus={item.players.injury_status}
                        stats={`${formatAvgPoints(avgFpts)} FP · ${fmtStat(stats?.avg_minutes_played)} MIN`} />
                </View>
                <StatCell style={styles.rosterTableStat} value={avgFpts} highlight />
                <StatCell style={styles.rosterTableStat} value={stats?.avg_minutes_played} />
                <StatCell style={styles.rosterTableStat} value={stats?.avg_points} />
                <StatCell style={styles.rosterTableStat} value={stats?.avg_rebounds} />
                <StatCell style={styles.rosterTableStat} value={stats?.avg_assists} />
                <StatCell style={styles.rosterTableStat} value={stats?.avg_steals} />
                <StatCell style={styles.rosterTableStat} value={stats?.avg_blocks} />
                <StatCell style={styles.rosterTableStat} value={stats?.avg_three_pointers_made} />
                <StatCell style={styles.rosterTableStat} value={stats?.avg_turnovers} />
                <StatCell style={styles.rosterTableStat} value={stats?.games_played} integer />
            </Pressable>
            <View style={styles.rosterTableActions}>
                {section === 'taxi' ? (
                    <Pressable style={styles.tableActionButton} onPress={() => onToggleTaxi(item)} disabled={actionDisabled}
                        accessibilityRole="button" accessibilityLabel={`Activate ${item.players.display_name}`}
                        accessibilityState={{ disabled: actionDisabled }} accessibilityHint={assetLockReason(locks)}>
                        <Text style={[styles.tableActionText, actionDisabled && styles.tableActionTextDisabled]} numberOfLines={1}>Activate</Text>
                    </Pressable>
                ) : canIR ? (
                    <Pressable style={styles.tableActionButton} onPress={() => onToggleIR(item)} disabled={actionDisabled}
                        accessibilityRole="button"
                        accessibilityLabel={`${rosterLocation(item) === 'ir' ? 'Activate' : 'Move to IR'} ${item.players.display_name}`}
                        accessibilityState={{ disabled: actionDisabled }} accessibilityHint={assetLockReason(locks)}>
                        <Text style={[styles.tableActionText, actionDisabled && styles.tableActionTextDisabled]} numberOfLines={1}>{rosterLocation(item) === 'ir' ? 'Activate' : 'IR'}</Text>
                    </Pressable>
                ) : null}
                <Pressable
                    style={styles.moreButton}
                    onPress={() => onPress(item)}
                    disabled={isBusy}
                    accessibilityRole="button"
                    accessibilityLabel={`More actions for ${item.players.display_name}`}
                    accessibilityState={{ disabled: isBusy }}
                >
                    <MaterialIcons name="more-horiz" size={controlSize.icon.md} color={colors.textSecondary} />
                </Pressable>
            </View>
        </View></View>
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

    const listRef = useRef<ScrollView>(null)
    const scrollRestoration = useScrollRestoration(JSON.stringify(['roster', user?.id, current?.id, leagueId]), listRef)
    const [togglingId, setTogglingId] = useState<string | null>(null)
    const [taxiingId, setTaxiingId] = useState<string | null>(null)
    const [cancellingId, setCancellingId] = useState<string | null>(null)
    const [droppingId, setDroppingId] = useState<string | null>(null)
    const [sheetPlayerRaw, setSheetPlayer] = useState<RosterPlayer | null>(null)
    const [activationPendingRaw, setActivationPending] = useState<{ rosterPlayerId: string; source: 'ir' | 'taxi'; limits: RosterLimits } | null>(null)
    const [activationSaving, setActivationSaving] = useState(false)
    const [irSwapPendingRaw, setIrSwapPending] = useState<{ injuredRosterPlayerId: string; limits: RosterLimits } | null>(null)
    const [irSwapSaving, setIrSwapSaving] = useState(false)
    const rosterRecoveryRunnerRef = useRef(createRosterRecoveryRunner())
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
    const sheetPlayer = ownsActionState ? sheetPlayerRaw : null
    const activationPending = ownsActionState ? activationPendingRaw : null
    const irSwapPending = ownsActionState ? irSwapPendingRaw : null

    useEffect(() => {
        activeOwnerRef.current = ownerIdentity
        rosterRecoveryRunnerRef.current = createRosterRecoveryRunner()
        setTogglingId(null)
        setTaxiingId(null)
        setCancellingId(null)
        setDroppingId(null)
        setSheetPlayer(null)
        setActivationPending(null)
        setActivationSaving(false)
        setIrSwapPending(null)
        setIrSwapSaving(false)
        setStateOwnerIdentity(ownerIdentity)
        return () => {
            activeOwnerRef.current = null
            actionGenerationRef.current += 1
        }
    }, [ownerIdentity])

    const rosterView = useScreenView<RosterView>(user?.id && current?.id && leagueId
        ? screenScope('roster', leagueId, current.id, {}, user.id) : null)
    const refreshRosterView = rosterView.refresh
    const data = useMemo(() => rosterView.data ? rosterViewData(rosterView.data) : null, [rosterView.data])
    const lineupPrefetched = useRef(false)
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

    const roster = useMemo(() => data?.roster ?? EMPTY_ROSTER, [data?.roster])
    const picks = useMemo(() => data?.picks ?? EMPTY_PICKS, [data?.picks])
    const claims = useMemo(() => data?.claims ?? EMPTY_CLAIMS, [data?.claims])
    useEffect(() => {
        if (cancellingId && !claims.some(claim => claim.id === cancellingId)) setCancellingId(null)
    }, [claims, cancellingId])
    const limits = useMemo(() => rosterLimits(currentLeague), [currentLeague])
    const limitsRef = useRef(limits)
    limitsRef.current = limits
    const limitsStillHold = useCallback((expected: RosterLimits) => {
        if (sameRosterLimits(expected, limitsRef.current)) return true
        const notice = staleRosterLimitsNotice(limitsRef.current)
        showAlert(notice.title, notice.message)
        return false
    }, [])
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
        onChanged: refresh,
    })
    const pendingClaimCount = claims.filter((claim) => claim.status === 'pending').length
    const avgMap = useMemo(() => data?.avgMap ?? EMPTY_AVG_MAP, [data?.avgMap])
    const avgStatsMap = useMemo(() => data?.avgStatsMap ?? EMPTY_STATS_MAP, [data?.avgStatsMap])
    const waiverPriority = data?.waiverPriority ?? null
    const claimsDetail = currentLeague?.waiver_mode === 'faab'
        ? `$${data?.faabBalance ?? '—'} left · Tiebreak #${waiverPriority ?? '—'}`
        : `Priority #${waiverPriority ?? '—'}`
    const load = refresh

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

    const handleToggleIR = useCallback(async (item: RosterPlayer) => {
        const generation = actionGenerationRef.current
        const identity = ownerIdentity
        if (!identity || !limits) return
        const ticket = scope.ticket()
        const lockMessage = onlineRef.current ? await getRosterStatusChangeLockMessage(item) : null
        if (!isCurrentAction(generation, identity) || !limitsStillHold(limits)) return
        if (lockMessage) {
            showAlert('Roster locked', lockMessage)
            return
        }

        const name = item.players.display_name

        if (rosterLocation(item) !== 'ir') {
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

        const title = rosterLocation(item) === 'ir' ? 'Activate from IR?' : 'Move to IR?'
        const message = rosterLocation(item) === 'ir'
            ? `Move ${name} back to your active roster?`
            : `Move ${name} to the injured reserve slot?`

        confirmAction(title, message, async () => {
            if (!isCurrentAction(generation, identity)) return
            await rosterRecoveryRunnerRef.current(async () => {
                if (!isCurrentAction(generation, identity) || !limitsStillHold(limits)) return
                setTogglingId(item.id)
                try {
                    await toggleIR(item.id, rosterLocation(item) !== 'ir')
                    if (isCurrentAction(generation, identity)) await load()
                } catch (e) {
                    if (isCurrentAction(generation, identity)) showAlert('Error', getErrorMessage(e))
                } finally {
                    if (isCurrentAction(generation, identity)) setTogglingId(null)
                }
            })
        })
    }, [ownerIdentity, scope, currentLeague, limits, partitioned, load, isCurrentAction, limitsStillHold])

    const handleToggleTaxi = useCallback(async (item: RosterPlayer) => {
        const generation = actionGenerationRef.current
        const identity = ownerIdentity
        if (!identity || !limits) return
        const lockMessage = onlineRef.current ? await getRosterStatusChangeLockMessage(item) : null
        if (!isCurrentAction(generation, identity) || !limitsStillHold(limits)) return
        if (lockMessage) {
            showAlert('Roster locked', lockMessage)
            return
        }

        if (rosterLocation(item) !== 'taxi') return
        const activeCount = partitioned.active.length
        if (activeCount >= limits.rosterSize) {
            setActivationPending({ rosterPlayerId: item.id, source: 'taxi', limits })
            return
        }
        confirmRosterActivation({ source: 'taxi', reserveName: item.players.display_name }, async () => {
            if (!isCurrentAction(generation, identity)) return
            await rosterRecoveryRunnerRef.current(async () => {
                if (!isCurrentAction(generation, identity) || !limitsStillHold(limits)) return
                setTaxiingId(item.id)
                try {
                    await toggleTaxi(item.id, false)
                    if (isCurrentAction(generation, identity)) await load()
                } catch (e) {
                    if (isCurrentAction(generation, identity)) showAlert('Error', getErrorMessage(e))
                } finally {
                    if (isCurrentAction(generation, identity)) setTaxiingId(null)
                }
            })
        })
    }, [ownerIdentity, limits, partitioned, load, isCurrentAction, limitsStillHold])

    function resolveActivationOverflow(freeRosterPlayerId: string, freeAction: 'drop' | 'ir') {
        if (!onlineRef.current) {
            showAlert('Offline', 'Check your connection before changing roster places.')
            return
        }
        const generation = actionGenerationRef.current
        const identity = ownerIdentity
        if (!identity || !activationPending || !isCurrentAction(generation, identity)) return
        const expectedLimits = activationPending.limits
        if (!activationLimitsStillHold(expectedLimits)) return
        const reserve = roster.find(item => item.id === activationPending.rosterPlayerId)
        const chosen = active.find(item => item.id === freeRosterPlayerId)
        if (!reserve || !chosen) return
        confirmRosterActivation({
            source: activationPending.source,
            reserveName: reserve.players.display_name,
            freeing: { name: chosen.players.display_name, action: freeAction },
        }, async () => {
            if (!isCurrentAction(generation, identity) || !activationLimitsStillHold(expectedLimits)) return
            await rosterRecoveryRunnerRef.current(async () => {
                setActivationSaving(true)
                try {
                    const lockMessage = onlineRef.current ? await getRosterStatusChangeLockMessage(chosen) : null
                    if (!isCurrentAction(generation, identity) || !activationLimitsStillHold(expectedLimits)) return
                    if (lockMessage) {
                        showAlert('Roster locked', lockMessage)
                        return
                    }
                    await activateRosterPlayerWithOverflow(reserve.id, activationPending.source, chosen.id, freeAction)
                    if (!isCurrentAction(generation, identity)) return
                    setActivationPending(null)
                    await load()
                } catch (error) {
                    if (isCurrentAction(generation, identity)) showAlert('Error', getErrorMessage(error))
                } finally {
                    if (isCurrentAction(generation, identity)) setActivationSaving(false)
                }
            })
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
        confirmRosterActivation({
            source: 'ir',
            reserveName: irPlayer.players.display_name,
            freeing: { name: injured.players.display_name, action: 'ir' },
        }, async () => {
            if (!ticket.live() || !isCurrentAction(generation, identity) || !irSwapLimitsStillHold(expectedLimits)) return
            await rosterRecoveryRunnerRef.current(async () => {
                ticket.commit(() => setIrSwapSaving(true))
                try {
                    const lockMessage = onlineRef.current
                        ? (await getRosterStatusChangeLockMessage(injured)) ?? (await getRosterStatusChangeLockMessage(irPlayer))
                        : null
                    if (!ticket.live() || !isCurrentAction(generation, identity) || !irSwapLimitsStillHold(expectedLimits)) return
                    if (lockMessage) {
                        showAlert('Roster locked', lockMessage)
                        return
                    }
                    await activateRosterPlayerWithOverflow(irPlayer.id, 'ir', injured.id, 'ir')
                    if (!ticket.live() || !isCurrentAction(generation, identity)) return
                    ticket.commit(() => setIrSwapPending(null))
                    await load()
                } catch (error) {
                    if (ticket.live() && isCurrentAction(generation, identity)) showAlert('Error', getErrorMessage(error))
                } finally {
                    ticket.commit(() => setIrSwapSaving(false))
                }
            })
        })
    }

    const handleDropPrompt = useCallback((item: RosterPlayer) => {
        const generation = actionGenerationRef.current
        const identity = ownerIdentity
        if (!identity) return
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            showAlert('Offline', 'Connect to the internet to drop a player.')
            return
        }
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
        confirmAction(
            `Drop ${item.players.display_name}?`,
            'They will stay on waivers until the first league-local midnight after 48 hours.',
            async () => {
                if (!isCurrentAction(generation, identity)) return
                await rosterRecoveryRunnerRef.current(async () => {
                    if (!isCurrentAction(generation, identity)) return
                    setDroppingId(item.id)
                    try {
                        await dropPlayer(item.id)
                        if (isCurrentAction(generation, identity)) await load()
                    } catch (e) {
                        if (isCurrentAction(generation, identity)) showAlert('Error', getErrorMessage(e))
                    } finally {
                        if (isCurrentAction(generation, identity)) setDroppingId(null)
                    }
                })
            },
            'Drop',
        )
    }, [ownerIdentity, load, isCurrentAction])

    const handleCancelClaim = useCallback(async (claimId: string) => {
        if (!current || cancellingId !== null) return
        const generation = actionGenerationRef.current
        const identity = ownerIdentity
        if (!identity) return
        setCancellingId(claimId)
        try {
            await cancelWaiverClaim(claimId, current.id)
        } catch (e) {
            if (isCurrentAction(generation, identity)) {
                setCancellingId(null)
                showAlert('Error', getErrorMessage(e))
            }
        }
    }, [current, ownerIdentity, isCurrentAction, cancellingId])

    const saveClaimEdit = useCallback(async (claim: WaiverClaim, updates: WaiverClaimEdit) => {
        if (!current) return
        const generation = actionGenerationRef.current
        const identity = ownerIdentity
        if (!identity) return
        try {
            if (!await rosterLegality.check(roster, undefined, claimEditChangesRosterCapacity(claim, updates))) return
            await editWaiverClaim(claim.id, current.id, updates)
            return isCurrentAction(generation, identity)
        } catch (e) {
            if (isCurrentAction(generation, identity) && !await rosterLegality.report(e)) showAlert('Error', getErrorMessage(e))
        }
    }, [current, ownerIdentity, isCurrentAction, rosterLegality, roster])

    const handleEditClaimBid = useCallback((claim: WaiverClaim, bidAmount: number) =>
        saveClaimEdit(claim, { dropPlayerId: claim.dropPlayerId, bidAmount }), [saveClaimEdit])

    const handleEditClaimTaxi = useCallback(async (claim: WaiverClaim, toTaxi: boolean) => {
        if (Boolean(claim.toTaxi) === toTaxi) return
        await saveClaimEdit(claim, { dropPlayerId: claim.dropPlayerId, bidAmount: claim.bidAmount, toTaxi, ...(toTaxi ? { toIr: false } : {}) })
    }, [saveClaimEdit])

    const handleReorderClaim = useCallback(async (claimId: string, direction: 'up' | 'down') => {
        if (!current) return
        const generation = actionGenerationRef.current
        const identity = ownerIdentity
        if (!identity) return
        try {
            await reorderWaiverClaim(claimId, current.id, direction)
        } catch (e) {
            if (isCurrentAction(generation, identity)) showAlert('Error', getErrorMessage(e))
        }
    }, [current, ownerIdentity, isCurrentAction])

    const trimBusyId = droppingId ?? togglingId ?? taxiingId

    const handleOpenRosterPlayer = useCallback((item: RosterPlayer) => {
        setSheetPlayer(item)
    }, [])

    const sheetActions = useMemo<RosterSheetAction[]>(() => {
        if (!sheetPlayer) return []
        const item = sheetPlayer
        const name = item.players.display_name

        const run = (action: () => void) => () => {
            setSheetPlayer(null)
            action()
        }
        const actions: RosterSheetAction[] = [{
            key: 'page',
            label: 'Player page',
            icon: 'person',
            accessibilityLabel: `View ${name} player page`,
            onPress: run(() => push(`/player/${item.players.id}`)),
        }]
        if (rosterLocation(item) === 'active' && rosterOverflow === 0) {
            actions.push({
                key: 'lineup',
                label: 'Move in lineup',
                icon: 'swap-vert',
                accessibilityLabel: `Move ${name} in lineup`,
                onPress: run(() => push(`/(modals)/lineup?playerId=${encodeURIComponent(item.players.id)}`)),
            })
        }
        if (rosterLocation(item) === 'taxi') {
            actions.push({ key: 'taxi', label: 'Activate from taxi squad', icon: 'arrow-upward', onPress: run(() => { void handleToggleTaxi(item) }) })
        } else {
            if (rosterLocation(item) === 'ir' || currentLeague?.status !== 'offseason' && isIREligible(item.players.injury_status)) {
                actions.push({
                    key: 'ir',
                    label: rosterLocation(item) === 'ir' ? 'Activate from IR' : 'Move to IR',
                    icon: 'local-hospital',
                    onPress: run(() => { void handleToggleIR(item) }),
                })
            }
        }
        if (!isTradingClosed(currentLeague)) {
            actions.push({ key: 'trade', label: 'Propose a trade', icon: 'swap-horiz', onPress: run(() => push('/(modals)/propose-trade')) })
        }
        actions.push({
            key: 'drop',
            disabled: false,
            label: 'Drop player',
            icon: 'person-remove',
            tone: 'danger',
            accessibilityLabel: `Drop ${name}`,
            onPress: run(() => handleDropPrompt(item)),
        })
        return actions
    }, [sheetPlayer, push, rosterOverflow, currentLeague, handleToggleIR, handleToggleTaxi, handleDropPrompt])

    const renderRosterContent = useCallback((item: RosterListItem) => {
        if (item._isHeader) {
            if (item._section === 'starters' || item._section === 'bench') {
                const starters = item._section === 'starters'
                return (
                    <>
                        <RosterSectionBand
                            label={starters ? 'Starters' : 'Bench'}
                            tone={starters ? 'starters' : 'default'}
                            detail={<Text style={styles.bandHint} numberOfLines={1}>
                                {starters ? `${startersFilled}/${lineup.starters.length} · today` : `${benchFilled}/${benchCapacity}`}
                            </Text>}
                        />
                        {showRosterTable && (starters || lineup.starters.length === 0) ? <RosterTableHeader /> : null}
                    </>
                )
            }
            if (item._section === 'taxi') {
                return <RosterSectionBand label="Taxi squad" tone="taxi" detail={<Text style={styles.bandHint} numberOfLines={1}>{taxi.length}/{taxiSlots}</Text>} />
            }
            if (item._section === 'ir') {
                return <RosterSectionBand label="Injured reserve" detail={<Text style={styles.bandHint} numberOfLines={1}>{ir.length}/{irSlots}</Text>} />
            }
            const label = item._section === 'picks' ? 'Draft picks' : 'Waiver claims'
            return <RosterSectionBand label={label} detail={item._section === 'claims' ? <Text style={styles.bandHint} numberOfLines={1}>{claimsDetail}</Text> : undefined} />
        }
        if (item._isEmpty) {
            return (
                <View style={[styles.emptySlot, !showRosterTable && styles.emptySlotPhone]}>
                    <RosterSlotTag slotType={item._slotType} />
                    <Text style={styles.emptySlotText}>
                        {item._section === 'ir' ? 'Empty IR slot'
                            : item._section === 'taxi' ? 'Empty taxi slot'
                                : item._section === 'bench' ? 'Empty bench slot'
                                    : `Empty ${item._slotType} slot`}
                    </Text>
                </View>
            )
        }
        if (item._section === 'claims') {
            return (
                <RosterClaimItem
                    claim={item as WaiverClaim}
                    onTimeline={() => current && push({ pathname: '/timeline', params: { memberId: current.id, entityId: item.id, filter: 'claims' } })}
                    cancellingId={cancellingId}
                    waiverMode={currentLeague?.waiver_mode ?? 'rolling'}
                    onCancel={handleCancelClaim}
                    onEditBid={handleEditClaimBid}
                    onEditTaxi={handleEditClaimTaxi}
                    onReorder={handleReorderClaim}
                />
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
                        isBusy={taxiingId === taxiItem.id}
                        onPress={handleOpenRosterPlayer}
                        onToggleIR={handleToggleIR}
                    allowIR={currentLeague?.status !== 'offseason'}
                        onToggleTaxi={handleToggleTaxi}
                    />
                )
            }
            return (
                <TaxiPlayerItem
                    item={item as RosterPlayer}
                    taxiingId={taxiingId}
                    avgFpts={avgMap.get((item as RosterPlayer).players.id)}
                    avgMinutes={avgStatsMap.get((item as RosterPlayer).players.id)?.avg_minutes_played}
                    onPress={handleOpenRosterPlayer}
                    onToggleTaxi={handleToggleTaxi}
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
                    isBusy={togglingId === rosterItem.id || taxiingId === rosterItem.id || droppingId === rosterItem.id}
                    onPress={handleOpenRosterPlayer}
                    onLongPress={handleDropPrompt}
                    onToggleIR={handleToggleIR}
                    allowIR={currentLeague?.status !== 'offseason'}
                    onToggleTaxi={handleToggleTaxi}
                />
            )
        }
        return (
            <RosterPlayerItem
                item={rosterItem}
                slotType={item._slotType}
                togglingId={togglingId}
                taxiingId={taxiingId}
                droppingId={droppingId}
                avgFpts={avgMap.get(rosterItem.players.id)}
                avgMinutes={avgStatsMap.get(rosterItem.players.id)?.avg_minutes_played}
                onPress={handleOpenRosterPlayer}
                onLongPress={handleDropPrompt}
                onToggleIR={handleToggleIR}
                allowIR={currentLeague?.status !== 'offseason'}
            />
        )
    }, [
        showRosterTable, avgMap, avgStatsMap, taxi, taxiSlots, ir.length, irSlots, lineup.starters.length,
        startersFilled, benchFilled, benchCapacity,
        togglingId, taxiingId, droppingId, cancellingId, claimsDetail,
        currentLeague?.waiver_mode, currentLeague?.status, current, push, handleOpenRosterPlayer,
        handleCancelClaim, handleEditClaimBid, handleEditClaimTaxi, handleReorderClaim,
        handleToggleIR, handleToggleTaxi, handleDropPrompt,
    ])

    const renderRosterItem = useCallback((item: RosterListItem) => (
        <View
            key={item._isHeader ? `header-${item._section}`
                : item._isEmpty ? `empty-${item._section}-${item._emptyIndex}`
                : ('pickId' in item ? item.pickId : item.id)}
            style={[
                styles.cardSlice,
                item._isHeader && styles.cardTop,
                item._sectionEnd ? styles.cardBottom : !item._isHeader && styles.rowDivider,
            ]}
        >
            {renderRosterContent(item)}
        </View>
    ), [renderRosterContent])

    if (!current) {
        if (leagueLoading) {
            return <Page title="Roster"><LoadingState /></Page>
        }
        return <NoLeagueState />
    }

    const sideCards = (
        <>
            <View style={[styles.cardSlice, styles.cardTop, picks.length === 0 && styles.cardBottom]}>
                <RosterSectionBand label="Draft picks" />
            </View>
            {picks.map((pick, index) => (
                <View
                    key={pick.pickId}
                    style={[styles.cardSlice, index === picks.length - 1 ? styles.cardBottom : styles.rowDivider]}
                >
                    <RosterPickItem pick={pick} myTeamName={current.team_name ?? ''} />
                </View>
            ))}
        </>
    )

    return (
        <Page title="Roster">
            <PageHeader
                tabs={(
                    <View style={styles.summary}>
                        <Text numberOfLines={1} style={[styles.summaryText, { minHeight: textStyles.meta.lineHeight, opacity: !data ? 0 : 1 }]} aria-busy={!data} accessibilityState={{ busy: !data }}>
                            {data ? `${active.length}/${limits?.rosterSize ?? '—'} active · ${ir.length}/${limits?.irSlots ?? '—'} IR · ${taxi.length}/${limits?.taxiSlots ?? '—'} taxi` : ''}
                        </Text>
                        <View style={styles.headerActions}>
                            {roster.length > 0 ? (
                                <Button
                                    size="inline"
                                    variant="outline"
                                    title="Edit lineup"
                                    onPress={() => push('/(modals)/lineup')}
                                    accessibilityLabel="Edit lineup and pins"
                                />
                            ) : null}
                            <ClaimsPill count={pendingClaimCount} />
                        </View>
                    </View>
                )}
            />

            {error ? (
                <ErrorBanner message="Failed to load roster. Tap to retry." onRetry={refresh} />
            ) : null}

            <RosterTrimBanner
                players={active}
                problems={getRosterProblems(roster, limits?.rosterSize ?? null)}
                onActivate={player => { if (rosterLocation(player) === 'taxi') void handleToggleTaxi(player); else void handleToggleIR(player) }}
                excess={rosterOverflow}
                irAvailable={ir.length < irSlots}
                busyId={trimBusyId}
                onDrop={handleDropPrompt}
                dropDisabled={false}
                onMoveToIR={(player) => { void rosterLegality.modalProps.onMoveToIR(player) }}
            />

            <DeferredContent ready={data != null} busy={loading || refreshing} fallback={<LoadingState />}>
            {roster.length === 0 && loading ? <LoadingState /> : (
                <View style={[styles.body, twoPane && styles.bodyTwoPane, { paddingHorizontal: twoPane ? padX : spacing.none }]}>
                    <View style={styles.main}>
                        <ScrollView
                            ref={listRef}
                            {...scrollRestoration}
                            contentContainerStyle={[styles.listContent, { paddingHorizontal: twoPane ? spacing.none : padX }]}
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
                            {listData.map(renderRosterItem)}
                        </ScrollView>
                    </View>
                    {twoPane ? (
                        <ScrollView style={[styles.rail, { width: railWidth }]} contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
                            {sideCards}
                        </ScrollView>
                    ) : null}
                </View>
            )}

            </DeferredContent>

            <RosterPlayerSheet
                player={sheetPlayer}
                avgFpts={sheetPlayer ? avgMap.get(sheetPlayer.players.id) : undefined}
                stats={sheetPlayer ? avgStatsMap.get(sheetPlayer.players.id) : undefined}
                actions={sheetActions}
                onClose={() => setSheetPlayer(null)}
            />

            {rosterLegality.modalProps.visible ? <IRResolutionModal {...rosterLegality.modalProps} /> : null}
            <ActivationOverflowModal
                pending={activationPending}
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
                injuredPlayer={irSwapInjuredPlayer}
                irPlayers={ir}
                irSlots={irSlots}
                saving={irSwapSaving}
                onSwap={resolveIRSwap}
                onCancel={() => { if (!irSwapSaving) setIrSwapPending(null) }}
            />
        </Page>
    )
}

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.bgScreen },

    summary: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        columnGap: spacing.md,
        rowGap: spacing.xs,
        minWidth: 0,
    },
    summaryText: { ...textStyles.meta, flexShrink: 1, minWidth: 0, fontWeight: fontWeight.semibold, fontVariant: ['tabular-nums'] as const },
    headerActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: spacing.sm, flexShrink: 0, marginLeft: 'auto' },

    body: { flex: 1, minHeight: 0 },
    bodyTwoPane: { flexDirection: 'row', gap: spacing['2xl'] },
    main: { flex: 1, minWidth: 0, minHeight: 0 },
    rail: { width: layout.railWidth, flexGrow: 0, flexShrink: 0 },
    listContent: { paddingBottom: spacing['2xl'] },

    cardSlice: {
        backgroundColor: colors.bgCard,
        borderLeftWidth: 1,
        borderRightWidth: 1,
        borderColor: colors.borderLight,
    },
    cardTop: {
        borderTopWidth: 1,
        borderTopLeftRadius: radii.xl,
        borderTopRightRadius: radii.xl,
        overflow: 'hidden',
    },
    cardBottom: {
        borderBottomWidth: 1,
        borderBottomLeftRadius: radii.xl,
        borderBottomRightRadius: radii.xl,
        marginBottom: spacing.md,
        overflow: 'hidden',
    },
    rowDivider: { borderBottomWidth: 1, borderBottomColor: colors.separator },
    bandHint: { ...textStyles.meta, color: colors.info },

    rosterTableHeader: { paddingHorizontal: spacing.lg },
    headerCell: { ...textStyles.tableHeader },
    rosterTableRow: {
        minHeight: table.rowHeight,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: spacing.lg,
    },
    rosterTableOpen: {
        flex: 1,
        minWidth: 0,
        minHeight: table.rowHeight,
        flexDirection: 'row',
        alignItems: 'center',
    },
    rosterTableSlot: { width: TABLE_SLOT_W, flexShrink: 0 },
    rosterTablePlayer: { flex: 1, minWidth: TABLE_PLAYER_MIN_W },
    rosterTablePlayerCell: {
        flex: 1,
        minWidth: TABLE_PLAYER_MIN_W,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
    },
    rosterTableStat: {
        ...textStyles.tableCell,
        width: table.statColWidth,
        flexShrink: 0,
        textAlign: 'right',
    },
    rosterTableActions: {
        width: TABLE_ACTIONS_W,
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: spacing.xs,
    },
    tableActionButton: {
        flexShrink: 0,
        minWidth: 52,
        minHeight: controlSize.minTouch,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 1,
        borderColor: colors.primaryBorder,
        borderRadius: radii.md,
        paddingHorizontal: spacing.md,
        backgroundColor: colors.primaryLight,
    },
    tableActionTextDisabled: { color: colors.textDisabled },
    tableActionText: { ...typeScale.caption, fontWeight: fontWeight.bold, color: colors.primaryDark },
    moreButton: {
        flexShrink: 0,
        width: controlSize.minTouch,
        height: controlSize.minTouch,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: radii.md,
    },

    emptySlot: {
        minHeight: controlSize.minTouch,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        paddingHorizontal: spacing.lg,
    },

    emptySlotPhone: { paddingHorizontal: spacing.sm, gap: spacing.md + spacing.lg - spacing.sm },
    emptySlotText: { ...textStyles.meta, flexShrink: 1, minWidth: 0, color: colors.textPlaceholder, fontStyle: 'italic' },
})

export { ScreenErrorFallback as ErrorBoundary } from '@/components/ScreenErrorFallback'
