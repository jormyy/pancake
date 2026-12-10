import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import { useIsFocused } from '@react-navigation/native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import { EmptyState } from '@/components/EmptyState'
import { PlayerAvatar } from '@/components/player/PlayerAvatar'
import { playerDetailRoute } from '@/components/player/navigation'
import { Card, FilterSelect, usePageMetrics } from '@/components/ui'
import { SectionBand } from '@/components/ui/SectionBand'
import { playerListStyles } from '@/components/ui/playerListStyles'
import {
    borderWidth,
    colors,
    controlSize,
    fontWeight,
    layout,
    radii,
    spacing,
    textStyles,
    typeScale,
} from '@/constants/tokens'
import { useLeagueContext } from '@/contexts/league-context'
import { useAuth } from '@/hooks/use-auth'
import { usePlayerSearch } from '@/hooks/use-player-search'
import {
    COMPARE_METRICS,
    compareLeader,
    formatCompareValue,
    type CompareMetric,
} from '@/lib/player-compare'
import { playerAverageLabel } from '@/lib/player-search-state'
import type { PlayerRow } from '@/lib/players'
import type { OwnedEntry } from '@/lib/roster'
import { STATS_WINDOW_OPTIONS, statsWindowDays, statsWindowLabel } from '@/lib/stats-window'

const EMPTY_OWNED_MAP = new Map<string, OwnedEntry>()
const EMPTY_WAIVER_IDS = new Set<string>()
const PICKER_LOAD_MORE_DISTANCE = 320
const FP_METRIC = COMPARE_METRICS.find((metric) => metric.key === 'FP') ?? COMPARE_METRICS[0]

function measureInWindow(node: unknown, callback: (y: number, height: number) => void) {
    const target = node as
        | { measureInWindow?: (done: (x: number, y: number, width: number, height: number) => void) => void }
        | null
    if (!target || typeof target.measureInWindow !== 'function') return false
    target.measureInWindow((_x, y, _width, height) => callback(y, height))
    return true
}

function measureViewport(node: unknown, fallback: unknown, callback: (y: number, height: number) => void) {
    const element = node as { getBoundingClientRect?: () => { top: number; height: number } } | null
    if (element && typeof element.getBoundingClientRect === 'function') {
        const rect = element.getBoundingClientRect()
        callback(rect.top, rect.height)
        return true
    }
    return measureInWindow(fallback, callback)
}

type SlotKey = 'a' | 'b'

function paramId(value: string | string[] | undefined): string | null {
    if (Array.isArray(value)) return value[0] || null
    return value || null
}

function playerLine(player: PlayerRow): string {
    const team = player.nba_team ?? 'FA'
    const position = player.position ?? player.eligible_positions[0] ?? '—'
    return `${team} · ${position}`
}

function CompareSlot({
    index,
    player,
    loading,
    active,
    onChoose,
    onChange,
    onOpen,
}: {
    index: 1 | 2
    player: PlayerRow | null
    loading: boolean
    active: boolean
    onChoose: () => void
    onChange: () => void
    onOpen: (player: PlayerRow) => void
}) {
    return (
        <View
            style={[styles.slot, active && styles.slotActive]}
            role="group"
            aria-label={`Player ${index}`}
            accessibilityLabel={`Player ${index}`}
        >
            {player ? (
                <>
                    <Pressable
                        style={styles.slotProfile}
                        onPress={() => onOpen(player)}
                        accessibilityRole="button"
                        accessibilityLabel={`Open ${player.display_name}`}
                    >
                        <PlayerAvatar
                            name={player.display_name}
                            nbaId={player.nba_id}
                            size={controlSize.avatar.sm}
                        />
                        <View style={styles.slotCopy}>
                            <Text style={styles.slotName} numberOfLines={2}>
                                {player.display_name}
                            </Text>
                            <Text style={styles.slotMeta} numberOfLines={1}>
                                {playerLine(player)}
                            </Text>
                        </View>
                    </Pressable>
                    <Pressable
                        style={styles.changeButton}
                        onPress={onChange}
                        accessibilityRole="button"
                        accessibilityLabel={`Change ${player.display_name}`}
                    >
                        <Text style={styles.changeText}>Change</Text>
                    </Pressable>
                </>
            ) : loading ? (
                <View style={styles.chooseButton}>
                    <Text style={styles.chooseText}>Loading…</Text>
                </View>
            ) : (
                <Pressable
                    style={styles.chooseButton}
                    onPress={onChoose}
                    accessibilityRole="button"
                    accessibilityLabel={`Choose player ${index}`}
                    accessibilityState={{ selected: active }}
                >
                    <MaterialIcons
                        name="add"
                        size={controlSize.icon.lg}
                        color={colors.primary}
                    />
                    <Text style={styles.chooseText}>{active ? 'Search below' : 'Choose player'}</Text>
                </Pressable>
            )}
        </View>
    )
}

function ValuePill({ value, leader }: { value: string; leader: boolean }) {
    return (
        <View style={[styles.valuePill, leader && styles.valuePillLeader]}>
            <Text style={[styles.valueText, leader && styles.valueTextLeader]} numberOfLines={1}>
                {value}
            </Text>
        </View>
    )
}

function CompareRow({
    metric,
    playerA,
    playerB,
}: {
    metric: CompareMetric
    playerA: PlayerRow
    playerB: PlayerRow
}) {
    const valueA = metric.value(playerA)
    const valueB = metric.value(playerB)
    const leader = compareLeader(metric, valueA, valueB)
    const textA = formatCompareValue(metric, valueA)
    const textB = formatCompareValue(metric, valueB)
    const result =
        leader === 'a'
            ? `${playerA.display_name} leads`
            : leader === 'b'
              ? `${playerB.display_name} leads`
              : leader === 'tie'
                ? 'Even'
                : 'No comparison'
    return (
        <View
            style={styles.row}
            accessible
            accessibilityLabel={`${metric.title}: ${playerA.display_name} ${textA}, ${playerB.display_name} ${textB}, ${result}`}
        >
            <View style={styles.valueColumn}>
                <ValuePill value={textA} leader={leader === 'a'} />
            </View>
            <View style={styles.metricColumn} pointerEvents="none">
                <Text style={styles.metricLabel} numberOfLines={1}>
                    {metric.label}
                </Text>
            </View>
            <View style={styles.valueColumn}>
                <ValuePill value={textB} leader={leader === 'b'} />
            </View>
        </View>
    )
}

export function PlayerCompareSection() {
    const params = useLocalSearchParams<{ a?: string; b?: string }>()
    const { push, setParams } = useRouter()
    const focused = useIsFocused()
    const { padX } = usePageMetrics()
    const { user } = useAuth()
    const { current, currentLeague, online, membershipValidated } = useLeagueContext()
    const leagueId = currentLeague?.id ?? null
    const aId = paramId(params.a)
    const bId = paramId(params.b)
    const chosenIds = useMemo(
        () => [aId, bId].filter((id): id is string => Boolean(id)),
        [aId, bId],
    )
    const [picking, setPicking] = useState<SlotKey | null>(() => (!aId ? 'a' : !bId ? 'b' : null))
    useEffect(() => {
        if (aId && bId) setPicking(null)
    }, [aId, bId])
    const pickerInput = useRef<TextInput>(null)
    const canSearch =
        membershipValidated && Boolean(user) && Boolean(current?.id) && Boolean(leagueId)

    const pair = usePlayerSearch(leagueId, EMPTY_OWNED_MAP, EMPTY_WAIVER_IDS, current?.id, {
        enabled: canSearch,
        online,
        focused,
        ownerId: user?.id,
        initialLiveStats: true,
        scoringSettings: currentLeague?.scoring_settings,
        includePlayerIds: chosenIds,
        defaultAvailability: 'all',
    })
    const picker = usePlayerSearch(leagueId, EMPTY_OWNED_MAP, EMPTY_WAIVER_IDS, current?.id, {
        enabled: canSearch && picking !== null,
        online,
        focused,
        ownerId: user?.id,
        scoringSettings: currentLeague?.scoring_settings,
        defaultAvailability: 'all',
    })

    const playerA = useMemo(
        () => pair.results.players.find((player) => player.id === aId) ?? null,
        [pair.results.players, aId],
    )
    const playerB = useMemo(
        () => pair.results.players.find((player) => player.id === bId) ?? null,
        [pair.results.players, bId],
    )
    const bothFilled = Boolean(aId && bId)
    const pairError = pair.results.error
    const pairBusy =
        chosenIds.length > 0 && !pairError && (pair.results.loading || pair.results.isSnapshot)
    const showComparison = Boolean(playerA && playerB)
    const otherId = picking === 'a' ? bId : aId
    const pickerRows = useMemo(
        () => picker.results.players.filter((player) => player.id !== otherId),
        [picker.results.players, otherId],
    )
    const scrollRef = useRef<ScrollView>(null)
    const listRef = useRef<View>(null)
    const pickerScroll = useRef({ offset: 0, height: 0 })
    const listBottom = useRef<number | null>(null)
    const measuring = useRef(false)
    const mounted = useRef(true)
    useEffect(() => {
        mounted.current = true
        return () => {
            mounted.current = false
        }
    }, [])
    const loadMorePicker = () => {
        if (
            !picking ||
            !online ||
            picker.results.error ||
            picker.results.isSnapshot ||
            picker.results.loading ||
            picker.results.loadingMore
        )
            return
        const bottom = listBottom.current
        const { offset, height } = pickerScroll.current
        if (bottom === null || height <= 0) return
        if (bottom - offset - height > PICKER_LOAD_MORE_DISTANCE) return
        void picker.results.loadMore()
    }
    const measurePickerList = () => {
        if (measuring.current) return
        const scroll = scrollRef.current
        const list = listRef.current
        if (!scroll || !list) return
        measuring.current = true
        const offset = pickerScroll.current.offset
        const scrollNode = (scroll as { getScrollableNode?: () => unknown }).getScrollableNode?.()
        const listMeasured = measureInWindow(list, (listY, listHeight) => {
            const scrollMeasured = measureViewport(scrollNode, scroll, (viewportY) => {
                measuring.current = false
                if (!mounted.current || listHeight <= 0) return
                listBottom.current = listY + listHeight - viewportY + offset
                loadMorePicker()
            })
            if (!scrollMeasured) measuring.current = false
        })
        if (!listMeasured) measuring.current = false
    }
    const periodLabel =
        pair.statsWindow.days === null
            ? playerAverageLabel(playerA?.stats_season_year ?? playerB?.stats_season_year)
            : statsWindowLabel(pair.statsWindow.range)
    const summary = playerA && playerB ? summarize(playerA, playerB) : ''
    const pairRetry = pair.results.retry

    const beginPicking = (slot: SlotKey) => {
        picker.search.setQuery('')
        setPicking(slot)
        pickerInput.current?.focus()
    }
    const cancelPicking = () => {
        picker.search.setQuery('')
        setPicking(null)
    }
    const choosePlayer = (slot: SlotKey, player: PlayerRow) => {
        if (slot === 'a') {
            setParams({ section: 'compare', a: player.id, ...(bId ? { b: bId } : {}) })
            if (!bId) {
                beginPicking('b')
                return
            }
        } else {
            setParams({ section: 'compare', ...(aId ? { a: aId } : {}), b: player.id })
            if (!aId) {
                beginPicking('a')
                return
            }
        }
        picker.search.setQuery('')
        setPicking(null)
    }

    return (
        <ScrollView
            ref={scrollRef}
            style={styles.screen}
            contentContainerStyle={[styles.root, { paddingHorizontal: padX }]}
            keyboardShouldPersistTaps="handled"
            stickyHeaderIndices={[0]}
            scrollEventThrottle={16}
            onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => {
                const { contentOffset, layoutMeasurement } = event.nativeEvent
                pickerScroll.current = {
                    offset: contentOffset.y,
                    height: layoutMeasurement.height,
                }
                loadMorePicker()
            }}
            onContentSizeChange={measurePickerList}
            onLayout={(event: LayoutChangeEvent) => {
                pickerScroll.current = {
                    ...pickerScroll.current,
                    height: event.nativeEvent.layout.height,
                }
                measurePickerList()
            }}
        >
            <View style={styles.stickySlots}>
                <View style={styles.slotsRow}>
                    <CompareSlot
                        index={1}
                        player={playerA}
                        loading={Boolean(aId) && !playerA && pairBusy}
                        active={picking === 'a'}
                        onChoose={() => beginPicking('a')}
                        onChange={() => beginPicking('a')}
                        onOpen={(player) => push(playerDetailRoute(player))}
                    />
                    <CompareSlot
                        index={2}
                        player={playerB}
                        loading={Boolean(bId) && !playerB && pairBusy}
                        active={picking === 'b'}
                        onChoose={() => beginPicking('b')}
                        onChange={() => beginPicking('b')}
                        onOpen={(player) => push(playerDetailRoute(player))}
                    />
                </View>
            </View>
            <View style={styles.content}>
                {picking ? (
                    <Card padding="lg" elevated="none" style={styles.pickerCard}>
                        <View style={styles.pickerSearchRow}>
                            <TextInput
                                ref={pickerInput}
                                style={playerListStyles.searchInput}
                                placeholder={`Search for player ${picking === 'a' ? 1 : 2}...`}
                                placeholderTextColor={colors.inputPlaceholder}
                                value={picker.search.query}
                                onChangeText={picker.search.setQuery}
                                autoCorrect={false}
                                autoFocus
                                clearButtonMode="while-editing"
                                accessibilityLabel={`Search players to compare as player ${picking === 'a' ? 1 : 2}`}
                            />
                        </View>
                        <View ref={listRef} style={styles.pickerList} onLayout={measurePickerList}>
                            {picker.results.error ? (
                                <EmptyState
                                    message="Players could not load."
                                    description={picker.results.error.message}
                                    actionLabel="Retry"
                                    onAction={() => {
                                        picker.results.retry()
                                    }}
                                    fullScreen={false}
                                />
                            ) : !online ? (
                                <EmptyState
                                    message="Offline. No player results."
                                    description="Reconnect to search players."
                                    fullScreen={false}
                                />
                            ) : picker.results.isSnapshot || picker.results.loading ? (
                                <EmptyState message="Loading players…" fullScreen={false} />
                            ) : pickerRows.length === 0 ? (
                                <EmptyState message="No players found." fullScreen={false} />
                            ) : (
                                pickerRows.map((player) => (
                                    <Pressable
                                        key={player.id}
                                        style={styles.resultRow}
                                        onPress={() => choosePlayer(picking, player)}
                                        accessibilityRole="button"
                                        accessibilityLabel={`Compare ${player.display_name}`}
                                    >
                                        <PlayerAvatar
                                            name={player.display_name}
                                            nbaId={player.nba_id}
                                            size={controlSize.avatar.sm}
                                        />
                                        <View style={styles.resultCopy}>
                                            <Text style={styles.resultName} numberOfLines={1}>
                                                {player.display_name}
                                            </Text>
                                            <Text style={styles.resultMeta} numberOfLines={1}>
                                                {`${playerLine(player)} · ${formatCompareValue(FP_METRIC, player.avg_fantasy_points)} FP`}
                                            </Text>
                                        </View>
                                    </Pressable>
                                ))
                            )}
                            {picker.results.loadingMore ? (
                                <Text
                                    style={styles.pickerLoadingText}
                                    accessibilityLiveRegion="polite"
                                >
                                    Loading more players…
                                </Text>
                            ) : null}
                        </View>
                        {bothFilled ? (
                            <Pressable
                                style={styles.cancelButton}
                                onPress={cancelPicking}
                                accessibilityRole="button"
                                accessibilityLabel="Cancel player search"
                            >
                                <Text style={styles.cancelText}>Cancel</Text>
                            </Pressable>
                        ) : null}
                    </Card>
                ) : null}

                {!showComparison && pairError ? (
                    <EmptyState
                        message="Players could not load."
                        description={pairError.message}
                        actionLabel="Retry"
                        onAction={() => {
                            pairRetry()
                        }}
                        fullScreen={false}
                    />
                ) : null}
                {!showComparison && !pairError && !online && chosenIds.length > 0 ? (
                    <EmptyState
                        message="Offline. Compare needs a connection."
                        description="Reconnect to load these players."
                        fullScreen={false}
                    />
                ) : null}
                {!showComparison && !pairError && online && pairBusy ? (
                    <EmptyState message="Loading players…" fullScreen={false} />
                ) : null}
                {!showComparison &&
                !pairError &&
                !pairBusy &&
                chosenIds.length === 0 &&
                !picking ? (
                    <EmptyState
                        message="Pick two players to compare."
                        description="Choose a player in each slot to see their stats side by side."
                        fullScreen={false}
                    />
                ) : null}
                {!showComparison && !pairError && !pairBusy && bothFilled ? (
                    <EmptyState
                        message="These players could not be found."
                        actionLabel="Retry"
                        onAction={() => {
                            pairRetry()
                        }}
                        fullScreen={false}
                    />
                ) : null}

                {showComparison && !online ? (
                    <Text style={styles.offlineNote}>Offline. Stats may be out of date.</Text>
                ) : null}
                {showComparison && pairError ? (
                    <EmptyState
                        message="Players could not refresh."
                        description={pairError.message}
                        actionLabel="Retry"
                        onAction={() => {
                            pairRetry()
                        }}
                        fullScreen={false}
                    />
                ) : null}

                {playerA && playerB ? (
                    <Card padding="none" elevated="none" style={styles.tableCard}>
                        <SectionBand
                            label="Comparison"
                            detail={
                                <Text style={styles.bandDetail} numberOfLines={1}>
                                    {periodLabel}
                                </Text>
                            }
                        />
                        <View style={styles.tableTools}>
                            <FilterSelect
                                variant="chip"
                                label="Statistics"
                                value={String(pair.statsWindow.days ?? 'season')}
                                options={STATS_WINDOW_OPTIONS}
                                onChange={(value) => {
                                    pair.statsWindow.setDays(statsWindowDays(value))
                                    pair.season.setValue(null)
                                }}
                            />
                            <Text style={styles.summaryText} numberOfLines={2}>
                                {summary}
                            </Text>
                        </View>
                        {COMPARE_METRICS.map((entry) => (
                            <CompareRow
                                key={entry.key}
                                metric={entry}
                                playerA={playerA}
                                playerB={playerB}
                            />
                        ))}
                    </Card>
                ) : null}
            </View>
        </ScrollView>
    )
}

function summarize(playerA: PlayerRow, playerB: PlayerRow): string {
    let aLeads = 0
    let bLeads = 0
    let even = 0
    for (const metric of COMPARE_METRICS) {
        const leader = compareLeader(metric, metric.value(playerA), metric.value(playerB))
        if (leader === 'a') aLeads += 1
        else if (leader === 'b') bLeads += 1
        else if (leader === 'tie') even += 1
    }
    return `${playerA.display_name} leads ${aLeads} · ${playerB.display_name} leads ${bLeads} · ${even} even`
}

const styles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bgScreen },
    root: {
        width: '100%',
        maxWidth: layout.formMaxWidth,
        alignSelf: 'center',
        paddingVertical: spacing.md,
    },
    content: { width: '100%', gap: spacing.md },
    stickySlots: { width: '100%', paddingBottom: spacing.sm, backgroundColor: colors.bgScreen },
    slotsRow: { flexDirection: 'row', alignItems: 'stretch', gap: spacing.md },
    slot: {
        flex: 1,
        minWidth: 0,
        justifyContent: 'space-between',
        gap: spacing.xs,
        padding: spacing.sm,
        borderRadius: radii.xl,
        borderCurve: 'continuous',
        borderWidth: borderWidth.thin,
        borderColor: colors.borderLight,
        backgroundColor: colors.bgCard,
    },
    slotActive: { borderColor: colors.primary },
    slotProfile: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: controlSize.minTouch },
    slotCopy: { flex: 1, minWidth: 0 },
    slotName: { ...typeScale.row, fontWeight: fontWeight.bold, color: colors.textPrimary },
    slotMeta: { ...textStyles.meta },
    changeButton: {
        minHeight: controlSize.minTouch,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: radii.md,
        borderWidth: borderWidth.thin,
        borderColor: colors.primaryBorder,
        backgroundColor: colors.primaryLight,
    },
    changeText: { ...typeScale.row, fontWeight: fontWeight.bold, color: colors.primaryDark },
    chooseButton: {
        flex: 1,
        minHeight: controlSize.minTouch * 2,
        alignItems: 'center',
        justifyContent: 'center',
        gap: spacing.xs,
        paddingHorizontal: spacing.sm,
        borderRadius: radii.md,
        borderWidth: borderWidth.thin,
        borderColor: colors.primaryBorder,
        backgroundColor: colors.primaryLight,
    },
    chooseText: {
        ...typeScale.row,
        fontWeight: fontWeight.semibold,
        color: colors.primaryDark,
        textAlign: 'center',
    },
    pickerCard: { gap: spacing.md },
    pickerSearchRow: { flexDirection: 'row' },
    pickerList: { gap: spacing.xxs },
    resultRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        minHeight: controlSize.minTouch,
        paddingHorizontal: spacing.sm,
        borderRadius: radii.md,
    },
    resultCopy: { flex: 1, minWidth: 0 },
    resultName: { ...typeScale.row, fontWeight: fontWeight.semibold, color: colors.textPrimary },
    resultMeta: { ...typeScale.caption, color: colors.textMuted },
    pickerLoadingText: {
        ...textStyles.meta,
        color: colors.textMuted,
        paddingVertical: spacing.xs,
        textAlign: 'center',
    },
    cancelButton: {
        alignSelf: 'flex-end',
        minHeight: controlSize.minTouch,
        justifyContent: 'center',
        paddingHorizontal: spacing.lg,
    },
    cancelText: { ...typeScale.row, fontWeight: fontWeight.semibold, color: colors.textSecondary },
    offlineNote: { ...textStyles.meta, color: colors.warningDark, paddingVertical: spacing.xs },
    tableCard: { overflow: 'hidden' },
    bandDetail: { ...typeScale.caption, color: colors.textMuted },
    tableTools: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm,
    },
    summaryText: {
        flex: 1,
        minWidth: 0,
        ...textStyles.meta,
        fontWeight: fontWeight.semibold,
        color: colors.textSecondary,
        fontVariant: ['tabular-nums'],
    },
    row: {
        position: 'relative',
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: controlSize.avatar.md,
        borderTopWidth: borderWidth.thin,
        borderTopColor: colors.separator,
    },
    valueColumn: { flex: 1, minWidth: 0, alignItems: 'center', paddingHorizontal: spacing.sm },
    metricColumn: { position: 'absolute', left: spacing.none, right: spacing.none, alignItems: 'center' },
    metricLabel: { ...typeScale.caption, fontWeight: fontWeight.semibold, color: colors.textMuted },
    valuePill: {
        minWidth: controlSize.avatar.md,
        paddingHorizontal: spacing.sm,
        paddingVertical: spacing.xxs,
        borderRadius: radii.sm,
        alignItems: 'center',
    },
    valuePillLeader: { backgroundColor: colors.primaryLight },
    valueText: { ...textStyles.tableCell, color: colors.textSecondary },
    valueTextLeader: { color: colors.primaryDark, fontWeight: fontWeight.bold },
})
