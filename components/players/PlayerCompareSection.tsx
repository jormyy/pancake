import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import { currentSeasonYear as resolveCurrentSeasonYear } from '@pancake/core'
import { useIsFocused } from '@react-navigation/native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    View,
    useWindowDimensions,
} from 'react-native'
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ViewStyle } from 'react-native'
import { EmptyState } from '@/components/EmptyState'
import { PlayerAvatar } from '@/components/player/PlayerAvatar'
import { matchupName } from '@/components/player/matchup-name'
import { playerDetailRoute } from '@/components/player/navigation'
import { Card, usePageMetrics } from '@/components/ui'
import {
    breakpoints,
    borderWidth,
    colors,
    controlSize,
    fontFamily,
    fontWeight,
    layout,
    radii,
    spacing,
    textStyles,
    typeScale,
} from '@/constants/tokens'
import { useLeagueContext } from '@/contexts/league-context'
import { useAuth } from '@/hooks/use-auth'
import { useLeagueDay } from '@/hooks/use-league-day'
import { usePlayerSearch } from '@/hooks/use-player-search'
import { useScope } from '@/hooks/use-scope'
import {
    buildCompareColumn,
    buildCompareGroups,
    compareCoverage,
    compareRowLeader,
    decodePeriod,
    encodePeriod,
    loadCompareCoverage,
    seasonsForPeriod,
    summarizeLeaders,
    type CompareColumn,
    type CompareCurrent,
    type CompareGroup,
    type ComparePeriod,
    type CompareRow,
    type PeriodContext,
    type SeasonCoverage,
} from '@/lib/player-compare'
import { formatStat } from '@/lib/format-points'
import type { CompareBio, CompareGame } from '@/lib/player-compare-types'
import type { PlayerRow } from '@/lib/players'
import type { OwnedEntry } from '@/lib/roster'
import { PlayerPeriodControl } from './PlayerPeriodControl'
import { useComparePlayerData } from './useComparePlayerData'

const EMPTY_OWNED_MAP = new Map<string, OwnedEntry>()
const EMPTY_WAIVER_IDS = new Set<string>()
const PICKER_LOAD_MORE_DISTANCE = 320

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

function slotName(player: PlayerRow, compact: boolean): string {
    return compact ? matchupName(player.display_name) : player.display_name
}

function CompareSlot({
    index,
    player,
    loading,
    active,
    compact,
    query,
    inputRef,
    onQuery,
    onChoose,
    onChange,
    onCancel,
    onOpen,
}: {
    index: 1 | 2
    player: PlayerRow | null
    loading: boolean
    active: boolean
    compact: boolean
    query: string
    inputRef: RefObject<TextInput | null>
    onQuery: (query: string) => void
    onChoose: () => void
    onChange: () => void
    onCancel: () => void
    onOpen: (player: PlayerRow) => void
}) {
    const name = player ? slotName(player, compact) : ''
    return (
        <View
            style={[styles.slot, active && styles.slotActive]}
            role="group"
            aria-label={`Player ${index}`}
            accessibilityLabel={`Player ${index}`}
        >
            {active ? (
                <>
                    <MaterialIcons
                        name="search"
                        size={controlSize.icon.md}
                        color={colors.primary}
                        style={styles.slotIcon}
                        aria-hidden
                    />
                    <TextInput
                        ref={inputRef}
                        style={styles.slotInput}
                        placeholder={`Search player ${index}`}
                        placeholderTextColor={colors.inputPlaceholder}
                        value={query}
                        onChangeText={onQuery}
                        autoCorrect={false}
                        clearButtonMode="while-editing"
                        autoFocus
                        accessibilityLabel={`Search players to compare as player ${index}`}
                    />
                    {player ? (
                        <Pressable
                            style={styles.slotAction}
                            onPress={onCancel}
                            accessibilityRole="button"
                            accessibilityLabel={`Cancel replacing ${player.display_name}`}
                        >
                            <Text style={styles.slotActionText} numberOfLines={1}>
                                Cancel
                            </Text>
                        </Pressable>
                    ) : null}
                </>
            ) : player ? (
                <>
                    <Pressable
                        style={styles.slotProfile}
                        onPress={() => onOpen(player)}
                        accessibilityRole="button"
                        accessibilityLabel={`Open ${player.display_name}`}
                    >
                        {compact ? null : (
                            <PlayerAvatar
                                name={player.display_name}
                                nbaId={player.nba_id}
                                size={controlSize.avatar.sm}
                            />
                        )}
                        <View style={styles.slotCopy}>
                            <Text style={styles.slotName} numberOfLines={1}>
                                {name}
                            </Text>
                            <Text style={styles.slotMeta} numberOfLines={1}>
                                {playerLine(player)}
                            </Text>
                        </View>
                    </Pressable>
                    <Pressable
                        style={styles.slotAction}
                        onPress={onChange}
                        accessibilityRole="button"
                        accessibilityLabel={`Change ${player.display_name}`}
                    >
                        <Text style={styles.slotActionText} numberOfLines={1}>
                            Change
                        </Text>
                    </Pressable>
                </>
            ) : loading ? (
                <Text style={styles.slotEmptyText}>Loading…</Text>
            ) : (
                <Pressable
                    style={styles.slotChoose}
                    onPress={onChoose}
                    accessibilityRole="button"
                    accessibilityLabel={`Choose player ${index}`}
                >
                    <MaterialIcons
                        name="add"
                        size={controlSize.icon.md}
                        color={colors.primary}
                        aria-hidden
                    />
                    <Text style={styles.slotEmptyText} numberOfLines={1}>
                        {`Player ${index}`}
                    </Text>
                </Pressable>
            )}
        </View>
    )
}

function cellAccessible(cell: CompareRow['a']): string {
    const partial = cell.partial ? ', partial' : ''
    const detail = cell.detail ? `, ${cell.detail}` : ''
    return `${cell.display}${partial}${detail}`
}

function ValuePill({ cell, leader }: { cell: CompareRow['a']; leader: boolean }) {
    return (
        <View style={[styles.valuePill, leader && styles.valuePillLeader]}>
            <Text style={[styles.valueText, leader && styles.valueTextLeader]} numberOfLines={2}>
                {cell.display}
                {cell.partial ? '*' : ''}
            </Text>
            {cell.detail ? (
                <Text style={styles.valueDetail} numberOfLines={1}>
                    {cell.detail}
                </Text>
            ) : null}
        </View>
    )
}

function CompareRowView({
    row,
    nameA,
    nameB,
}: {
    row: CompareRow
    nameA: string
    nameB: string
}) {
    const leader = compareRowLeader(row)
    const result =
        leader === 'a'
            ? `${nameA} leads`
            : leader === 'b'
              ? `${nameB} leads`
              : leader === 'tie'
                ? 'Even'
                : 'No comparison'
    return (
        <View
            style={styles.row}
            accessible
            accessibilityLabel={`${row.title}: ${nameA} ${cellAccessible(row.a)}, ${nameB} ${cellAccessible(row.b)}, ${result}`}
        >
            <View style={styles.valueColumn}>
                <ValuePill cell={row.a} leader={leader === 'a'} />
            </View>
            <View style={styles.metricColumn} pointerEvents="none">
                <Text style={styles.metricLabel} numberOfLines={2}>
                    {row.label}
                </Text>
            </View>
            <View style={styles.valueColumn}>
                <ValuePill cell={row.b} leader={leader === 'b'} />
            </View>
        </View>
    )
}

function GroupSection({
    group,
    open,
    onToggle,
    nameA,
    nameB,
    divided,
}: {
    group: CompareGroup
    open: boolean
    onToggle: () => void
    nameA: string
    nameB: string
    divided: boolean
}) {
    return (
        <View style={divided && styles.groupDivided}>
            <Pressable
                style={styles.groupHeader}
                onPress={onToggle}
                accessibilityRole="button"
                aria-expanded={open}
                accessibilityLabel={`${open ? 'Hide' : 'Show'} ${group.label}`}
            >
                <Text style={styles.groupLabel}>{group.label}</Text>
                {group.detail ? <Text style={styles.groupDetail}>{group.detail}</Text> : null}
                <View style={styles.groupSpacer} />
                <MaterialIcons
                    name={open ? 'expand-less' : 'expand-more'}
                    size={controlSize.icon.md}
                    color={colors.textMuted}
                    aria-hidden
                />
            </Pressable>
            {open
                ? group.rows.map((row) => (
                      <CompareRowView key={row.key} row={row} nameA={nameA} nameB={nameB} />
                  ))
                : null}
        </View>
    )
}

function seasonsOf(games: CompareGame[]): number[] {
    return [...new Set(games.map((game) => game.seasonYear))].sort((a, b) => a - b)
}

function compareContext(
    bio: CompareBio | null,
    games: CompareGame[],
    today: string,
    seasonYear: number,
    coverage: Record<number, SeasonCoverage>,
): PeriodContext {
    const dates = games.map((game) => game.gameDate).sort()
    return {
        today,
        currentSeasonYear: seasonYear,
        seasonsWithRecords: seasonsOf(games),
        coverage,
        historyStart: dates[0] ?? null,
        historyEnd: dates.at(-1) ?? null,
        bio,
    }
}

function currentSnapshot(player: PlayerRow | null): CompareCurrent | null {
    if (!player) return null
    return {
        status: player.status,
        jerseyNumber: null,
        team: player.nba_team,
        position: player.position,
        eligiblePositions: player.eligible_positions,
        injuryStatus: player.injury_status,
        injuryReason: null,
        injuryExpectedReturn: null,
        dynastyRank: player.dynasty_rank ?? null,
        projectionFantasyPoints: player.projection_fantasy_points ?? null,
        projectionOpponent: player.projection_opponent ?? null,
        projectionDate: player.projection_date ?? null,
    }
}

export function PlayerCompareSection() {
    const params = useLocalSearchParams<{
        a?: string
        b?: string
        p?: string
        pa?: string
        pb?: string
    }>()
    const { push, setParams } = useRouter()
    const focused = useIsFocused()
    const { padX } = usePageMetrics()
    const compact = useWindowDimensions().width < breakpoints.phone
    const { user } = useAuth()
    const { current, currentLeague, online, membershipValidated } = useLeagueContext()
    const leagueId = currentLeague?.id ?? null
    const today = useLeagueDay('America/New_York')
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
    const seasonYear =
        playerA?.stats_season_year ?? playerB?.stats_season_year ?? resolveCurrentSeasonYear()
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
    const pickerScroll = useRef({ offset: 0, height: 0 })
    const pickerLayout = useRef({ contentY: 0, cardY: 0, listY: 0, listHeight: 0 })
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
        const { contentY, cardY, listY, listHeight } = pickerLayout.current
        const { offset, height } = pickerScroll.current
        if (listHeight <= 0 || height <= 0) return
        const bottom = contentY + cardY + listY + listHeight
        if (bottom - offset - height > PICKER_LOAD_MORE_DISTANCE) return
        void picker.results.loadMore()
    }
    const trackPickerEdge = (key: 'contentY' | 'cardY' | 'listY') => (event: LayoutChangeEvent) => {
        pickerLayout.current[key] = event.nativeEvent.layout.y
        loadMorePicker()
    }
    const trackPickerList = (event: LayoutChangeEvent) => {
        pickerLayout.current.listY = event.nativeEvent.layout.y
        pickerLayout.current.listHeight = event.nativeEvent.layout.height
        loadMorePicker()
    }

    const sharedPeriod = useMemo<ComparePeriod>(
        () => decodePeriod(paramId(params.p)) ?? { kind: 'current' },
        [params.p],
    )
    const [separate, setSeparate] = useState(
        () => Boolean(paramId(params.pa) || paramId(params.pb)),
    )
    useEffect(() => {
        setSeparate(Boolean(paramId(params.pa) || paramId(params.pb)))
    }, [params.pa, params.pb])
    const periodA = useMemo<ComparePeriod>(
        () => (separate ? decodePeriod(paramId(params.pa)) ?? sharedPeriod : sharedPeriod),
        [separate, params.pa, sharedPeriod],
    )
    const periodB = useMemo<ComparePeriod>(
        () => (separate ? decodePeriod(paramId(params.pb)) ?? sharedPeriod : sharedPeriod),
        [separate, params.pb, sharedPeriod],
    )

    const {
        data: playerDataA,
        loading: playerLoadingA,
        error: playerErrorA,
        retry: retryPlayerA,
    } = useComparePlayerData(aId, leagueId, canSearch && Boolean(aId))
    const {
        data: playerDataB,
        loading: playerLoadingB,
        error: playerErrorB,
        retry: retryPlayerB,
    } = useComparePlayerData(bId, leagueId, canSearch && Boolean(bId))

    const seasonChoices = useMemo(
        () =>
            [
                ...new Set([
                    ...seasonsOf(playerDataA?.games ?? []),
                    ...seasonsOf(playerDataB?.games ?? []),
                ]),
            ].sort((a, b) => b - a),
        [playerDataA, playerDataB],
    )

    const coverageSeasons = useMemo(() => {
        const years = new Set<number>([seasonYear])
        const gamesA = playerDataA?.games ?? []
        const gamesB = playerDataB?.games ?? []
        for (const game of [...gamesA, ...gamesB]) years.add(game.seasonYear)
        const add = (games: CompareGame[], bio: CompareBio | null, period: ComparePeriod) => {
            for (const year of seasonsForPeriod(period, {
                today,
                currentSeasonYear: seasonYear,
                seasonsWithRecords: seasonsOf(games),
                coverage: {},
                historyStart: null,
                historyEnd: null,
                bio,
            })) {
                years.add(year)
            }
        }
        add(gamesA, playerDataA?.bio ?? null, periodA)
        add(gamesB, playerDataB?.bio ?? null, periodB)
        return [...years].sort((a, b) => a - b)
    }, [playerDataA, playerDataB, periodA, periodB, seasonYear, today])
    const coverageKey = coverageSeasons.join(',')

    const [coverage, setCoverage] = useState<Record<number, SeasonCoverage>>({})
    const [coverageError, setCoverageError] = useState<Error | null>(null)
    const [coverageAttempt, setCoverageAttempt] = useState(0)
    const coverageScope = useScope('compare-coverage', coverageKey, coverageAttempt)
    useEffect(() => {
        const years = coverageKey ? coverageKey.split(',').map(Number) : []
        if (years.length === 0) return
        const ticket = coverageScope.latest()
        setCoverageError(null)
        loadCompareCoverage(years)
            .then((next) => {
                ticket.commit(() => setCoverage((previous) => ({ ...previous, ...next })))
            })
            .catch((error: unknown) => {
                ticket.commit(() => {
                    setCoverageError(error instanceof Error ? error : new Error(String(error)))
                })
            })
    }, [coverageKey, coverageScope])
    const coverageReady = coverageSeasons.every((year) => Boolean(coverage[year]))

    const columnA = useMemo<CompareColumn | null>(() => {
        if (!playerDataA || !coverageReady) return null
        return buildCompareColumn(periodA, {
            ...compareContext(playerDataA.bio, playerDataA.games, today, seasonYear, coverage),
            games: playerDataA.games,
            scoring: currentLeague?.scoring_settings,
        })
    }, [playerDataA, coverageReady, periodA, today, seasonYear, coverage, currentLeague?.scoring_settings])
    const columnB = useMemo<CompareColumn | null>(() => {
        if (!playerDataB || !coverageReady) return null
        return buildCompareColumn(periodB, {
            ...compareContext(playerDataB.bio, playerDataB.games, today, seasonYear, coverage),
            games: playerDataB.games,
            scoring: currentLeague?.scoring_settings,
        })
    }, [playerDataB, coverageReady, periodB, today, seasonYear, coverage, currentLeague?.scoring_settings])

    const groups = useMemo<CompareGroup[] | null>(() => {
        if (!columnA || !columnB) return null
        return buildCompareGroups(
            columnA,
            columnB,
            playerDataA?.bio ?? null,
            playerDataB?.bio ?? null,
            currentSnapshot(playerA),
            currentSnapshot(playerB),
            today,
        )
    }, [columnA, columnB, playerDataA, playerDataB, playerA, playerB, today])

    const spans = useMemo(
        () => (columnA && columnB ? compareCoverage(columnA, columnB) : null),
        [columnA, columnB],
    )
    const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
    const perGameRows = groups?.find((group) => group.key === 'perGame')?.rows ?? []
    const hasSummary = Boolean(
        columnA && columnB && columnA.gamesPlayed > 0 && columnB.gamesPlayed > 0 && perGameRows.length,
    )
    const leaders = (short: boolean) =>
        summarizeLeaders(
            perGameRows,
            playerA ? slotName(playerA, short) : 'Player 1',
            playerB ? slotName(playerB, short) : 'Player 2',
        )
    const summary = hasSummary ? leaders(compact) : ''
    const summaryLabel = hasSummary ? leaders(false) : ''
    const hasPartial = Boolean(
        groups?.some((group) => group.rows.some((row) => row.a.partial || row.b.partial)),
    )
    const historyLoading = playerLoadingA || playerLoadingB || !coverageReady
    const historyError = playerErrorA ?? playerErrorB ?? coverageError

    const beginPicking = (slot: SlotKey) => {
        picker.search.setQuery('')
        setPicking(slot)
        pickerInput.current?.focus()
    }
    const cancelPicking = () => {
        picker.search.setQuery('')
        setPicking(!aId ? 'a' : !bId ? 'b' : null)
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
    const setSharedPeriod = (next: ComparePeriod) => {
        setParams({
            section: 'compare',
            p: encodePeriod(next),
            pa: undefined,
            pb: undefined,
        })
    }
    const setSlotPeriod = (slot: SlotKey, next: ComparePeriod) => {
        setParams({
            section: 'compare',
            p: encodePeriod(sharedPeriod),
            ...(slot === 'a' ? { pa: encodePeriod(next) } : { pb: encodePeriod(next) }),
        })
    }
    const toggleSeparate = () => {
        if (separate) {
            setSeparate(false)
            setParams({
                section: 'compare',
                p: encodePeriod(periodA),
                pa: undefined,
                pb: undefined,
            })
            return
        }
        setSeparate(true)
        setParams({
            section: 'compare',
            p: encodePeriod(periodA),
            pa: encodePeriod(periodA),
            pb: encodePeriod(periodB),
        })
    }
    const retryHistory = () => {
        if (playerErrorA) retryPlayerA()
        if (playerErrorB) retryPlayerB()
        if (coverageError) setCoverageAttempt((value) => value + 1)
    }

    return (
        <ScrollView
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
            onLayout={(event: LayoutChangeEvent) => {
                pickerScroll.current = {
                    ...pickerScroll.current,
                    height: event.nativeEvent.layout.height,
                }
                loadMorePicker()
            }}
        >
            <View style={styles.stickySlots}>
                <View style={styles.slotsRow}>
                    {(['a', 'b'] as const).map((slot) => (
                        <CompareSlot
                            key={slot}
                            index={slot === 'a' ? 1 : 2}
                            player={slot === 'a' ? playerA : playerB}
                            loading={Boolean(slot === 'a' ? aId : bId) && !(slot === 'a' ? playerA : playerB) && pairBusy}
                            active={picking === slot}
                            compact={compact}
                            query={picker.search.query}
                            inputRef={pickerInput}
                            onQuery={picker.search.setQuery}
                            onChoose={() => beginPicking(slot)}
                            onChange={() => beginPicking(slot)}
                            onCancel={cancelPicking}
                            onOpen={(player) => push(playerDetailRoute(player))}
                        />
                    ))}
                </View>
            </View>
            <View
                testID="compare-picker-content"
                style={styles.content}
                onLayout={trackPickerEdge('contentY')}
            >
                {picking ? (
                    <View testID="compare-picker-card" onLayout={trackPickerEdge('cardY')}>
                        <Card padding="xs" elevated="none">
                            <View
                                testID="compare-picker-list"
                                style={styles.pickerList}
                                onLayout={trackPickerList}
                            >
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
                                                    {`${playerLine(player)} · ${formatStat(player.avg_fantasy_points)} FP`}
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
                        </Card>
                    </View>
                ) : null}

                {!showComparison && pairError ? (
                    <EmptyState
                        message="Players could not load."
                        description={pairError.message}
                        actionLabel="Retry"
                        onAction={() => {
                            pair.results.retry()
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
                            pair.results.retry()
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
                            pair.results.retry()
                        }}
                        fullScreen={false}
                    />
                ) : null}

                {showComparison && !picking ? (
                    <>
                        <View style={styles.periodBar}>
                            {separate ? (
                                <>
                                    <View style={styles.periodRow}>
                                        <PlayerPeriodControl
                                            period={periodA}
                                            seasons={seasonChoices}
                                            today={today}
                                            label="Player 1 period"
                                            onChange={(next) => setSlotPeriod('a', next)}
                                        />
                                        <PlayerPeriodControl
                                            period={periodB}
                                            seasons={seasonChoices}
                                            today={today}
                                            label="Player 2 period"
                                            onChange={(next) => setSlotPeriod('b', next)}
                                        />
                                    </View>
                                    <Pressable
                                        style={[
                                            styles.separateToggle,
                                            separate && styles.separateToggleOn,
                                        ]}
                                        onPress={toggleSeparate}
                                        accessibilityRole="switch"
                                        aria-checked={separate}
                                        accessibilityState={{ checked: separate }}
                                        accessibilityLabel="Separate periods"
                                    >
                                        <View
                                            style={[
                                                styles.toggleIndicator,
                                                separate && styles.toggleIndicatorOn,
                                            ]}
                                        >
                                            {separate ? (
                                                <MaterialIcons
                                                    name="check"
                                                    size={controlSize.icon.sm}
                                                    color={colors.onAccent}
                                                    aria-hidden
                                                />
                                            ) : null}
                                        </View>
                                        <Text
                                            style={[
                                                styles.separateText,
                                                separate && styles.separateTextOn,
                                            ]}
                                        >
                                            Separate periods
                                        </Text>
                                    </Pressable>
                                </>
                            ) : (
                                <View style={styles.periodRow}>
                                    <PlayerPeriodControl
                                        period={sharedPeriod}
                                        seasons={seasonChoices}
                                        today={today}
                                        label="Period"
                                        onChange={setSharedPeriod}
                                    />
                                    <Pressable
                                        style={[
                                            styles.separateToggle,
                                            separate && styles.separateToggleOn,
                                        ]}
                                        onPress={toggleSeparate}
                                        accessibilityRole="switch"
                                        aria-checked={separate}
                                        accessibilityState={{ checked: separate }}
                                        accessibilityLabel="Separate periods"
                                    >
                                        <View
                                            style={[
                                                styles.toggleIndicator,
                                                separate && styles.toggleIndicatorOn,
                                            ]}
                                        >
                                            {separate ? (
                                                <MaterialIcons
                                                    name="check"
                                                    size={controlSize.icon.sm}
                                                    color={colors.onAccent}
                                                    aria-hidden
                                                />
                                            ) : null}
                                        </View>
                                        <Text
                                            style={[
                                                styles.separateText,
                                                separate && styles.separateTextOn,
                                            ]}
                                        >
                                            Separate periods
                                        </Text>
                                    </Pressable>
                                </View>
                            )}
                        </View>

                        {spans ? (
                            <View style={styles.coverage}>
                                {spans.shared.span || spans.shared.detail || spans.shared.note ? (
                                    <Text style={styles.coverageShared}>
                                        {[spans.shared.span, spans.shared.detail]
                                            .filter(Boolean)
                                            .join(' · ')}
                                        {spans.shared.note ? (
                                            <Text style={styles.spanNote}>
                                                {`${spans.shared.span || spans.shared.detail ? ' · ' : ''}${spans.shared.note}`}
                                            </Text>
                                        ) : null}
                                    </Text>
                                ) : null}
                                <View style={styles.spanRow}>
                                    {[spans.a, spans.b].map((column, index) => (
                                        <View
                                            key={index}
                                            style={styles.spanColumn}
                                            accessible
                                            accessibilityLabel={[
                                                `Player ${index + 1}`,
                                                column.span,
                                                column.detail,
                                                column.note,
                                            ]
                                                .filter(Boolean)
                                                .join(', ')}
                                        >
                                            <Text style={styles.spanText}>{column.span}</Text>
                                            {column.detail ? (
                                                <Text style={styles.spanDetail}>{column.detail}</Text>
                                            ) : null}
                                            {column.note ? (
                                                <Text style={styles.spanNote}>{column.note}</Text>
                                            ) : null}
                                        </View>
                                    ))}
                                </View>
                            </View>
                        ) : null}

                        {historyError ? (
                            <EmptyState
                                message="Player history could not load."
                                description={historyError.message}
                                actionLabel="Retry"
                                onAction={retryHistory}
                                fullScreen={false}
                            />
                        ) : historyLoading ? (
                            <EmptyState message="Loading player history…" fullScreen={false} />
                        ) : null}

                        {groups && !historyError ? (
                            <Card padding="none" elevated="none" style={styles.tableCard}>
                                {summary ? (
                                    <View style={styles.summaryRow}>
                                        <Text
                                            style={styles.summaryText}
                                            numberOfLines={2}
                                            accessibilityLabel={summaryLabel}
                                        >
                                            {summary}
                                        </Text>
                                    </View>
                                ) : null}
                                {groups.map((group, index) => (
                                    <GroupSection
                                        key={group.key}
                                        group={group}
                                        divided={index > 0 || Boolean(summary)}
                                        open={!collapsed[group.key]}
                                        onToggle={() =>
                                            setCollapsed((previous) => ({
                                                ...previous,
                                                [group.key]: !previous[group.key],
                                            }))
                                        }
                                        nameA={playerA?.display_name ?? 'Player 1'}
                                        nameB={playerB?.display_name ?? 'Player 2'}
                                    />
                                ))}
                                {hasPartial ? (
                                    <Text style={styles.legend}>
                                        * Stat recorded in fewer games than GP
                                    </Text>
                                ) : null}
                            </Card>
                        ) : null}
                    </>
                ) : null}
            </View>
        </ScrollView>
    )
}

const styles = StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bgScreen },
    root: {
        width: '100%',
        maxWidth: layout.formMaxWidth,
        alignSelf: 'center',
        paddingVertical: spacing.md,
    },
    content: { width: '100%', gap: spacing.sm },
    stickySlots: { width: '100%', paddingBottom: spacing.sm, backgroundColor: colors.bgScreen },
    slotsRow: { flexDirection: 'row', alignItems: 'stretch', gap: spacing.sm },
    slot: {
        flex: 1,
        minWidth: 0,
        minHeight: controlSize.minTouch + borderWidth.thin * 2,
        flexDirection: 'row',
        alignItems: 'stretch',
        overflow: 'hidden',
        borderRadius: radii.lg,
        borderCurve: 'continuous',
        borderWidth: borderWidth.thin,
        borderColor: colors.borderLight,
        backgroundColor: colors.bgCard,
    },
    slotActive: {
        borderColor: colors.primary,
        ...(Platform.OS === 'web' ? ({ boxShadow: `0 0 0 2px ${colors.primaryLight}` } as ViewStyle) : {}),
    },
    slotProfile: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.xs,
        paddingLeft: spacing.sm,
        paddingRight: spacing.xs,
    },
    slotCopy: { flex: 1, minWidth: 0 },
    slotName: { ...typeScale.row, fontWeight: fontWeight.bold, color: colors.textPrimary },
    slotMeta: { ...typeScale.caption, color: colors.textMuted },
    slotAction: {
        minWidth: controlSize.minTouch,
        paddingHorizontal: spacing.sm,
        alignItems: 'center',
        justifyContent: 'center',
        borderLeftWidth: borderWidth.thin,
        borderLeftColor: colors.primaryBorder,
        backgroundColor: colors.primaryLight,
    },
    slotActionText: {
        ...typeScale.caption,
        fontWeight: fontWeight.bold,
        color: colors.primaryDark,
    },
    slotIcon: { alignSelf: 'center', marginLeft: spacing.sm },
    slotInput: {
        flex: 1,
        minWidth: 0,
        paddingHorizontal: spacing.xs,
        fontSize: controlSize.field.fontSize,
        fontFamily: fontFamily.control,
        color: colors.textPrimary,
        ...(Platform.OS === 'web' ? { outlineWidth: 0 } : {}),
    },
    slotChoose: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: spacing.xxs,
        paddingHorizontal: spacing.sm,
        backgroundColor: colors.primaryLight,
    },
    slotEmptyText: {
        ...typeScale.row,
        alignSelf: 'center',
        fontWeight: fontWeight.semibold,
        color: colors.primaryDark,
    },
    periodBar: { width: '100%', gap: spacing.xs },
    periodRow: { flexDirection: 'row', alignItems: 'stretch', gap: spacing.sm },
    separateToggle: {
        alignSelf: 'flex-start',
        minHeight: controlSize.minTouch,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.xs,
        justifyContent: 'center',
        paddingHorizontal: spacing.sm,
        borderRadius: radii.md,
        borderWidth: borderWidth.thin,
        borderColor: colors.borderLight,
        backgroundColor: colors.bgCard,
    },
    separateToggleOn: {
        borderColor: colors.primaryBorder,
        backgroundColor: colors.primaryLight,
    },
    toggleIndicator: {
        width: controlSize.badge.height,
        height: controlSize.badge.height,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: radii.sm,
        borderWidth: borderWidth.thin,
        borderColor: colors.border,
        backgroundColor: colors.bgCard,
    },
    toggleIndicatorOn: {
        borderColor: colors.primary,
        backgroundColor: colors.primary,
    },
    separateText: {
        ...typeScale.caption,
        fontWeight: fontWeight.semibold,
        color: colors.textSecondary,
    },
    separateTextOn: { color: colors.primaryDark },
    coverage: { width: '100%', gap: spacing.xxs },
    coverageShared: { ...typeScale.micro, color: colors.textMuted },
    spanRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
    spanColumn: { flex: 1, minWidth: 0, gap: spacing.xxs },
    spanText: {
        ...typeScale.caption,
        fontWeight: fontWeight.semibold,
        color: colors.textSecondary,
    },
    spanDetail: { ...typeScale.micro, color: colors.textMuted },
    spanNote: { ...typeScale.micro, color: colors.warningDark },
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
    offlineNote: { ...textStyles.meta, color: colors.warningDark, paddingVertical: spacing.xs },
    tableCard: { overflow: 'hidden' },
    summaryRow: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
    summaryText: {
        ...textStyles.meta,
        fontWeight: fontWeight.semibold,
        color: colors.textSecondary,
        fontVariant: ['tabular-nums'],
    },
    groupDivided: { borderTopWidth: borderWidth.thin, borderTopColor: colors.separator },
    groupHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        minHeight: controlSize.minTouch,
        paddingHorizontal: spacing.md,
    },
    groupLabel: {
        ...typeScale.row,
        fontWeight: fontWeight.bold,
        color: colors.textPrimary,
    },
    groupDetail: { ...typeScale.micro, color: colors.textMuted },
    groupSpacer: { flex: 1 },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: controlSize.avatar.md,
        borderTopWidth: borderWidth.thin,
        borderTopColor: colors.separator,
    },
    valueColumn: {
        flex: 1,
        minWidth: 0,
        alignItems: 'center',
        paddingHorizontal: spacing.xxs,
    },
    metricColumn: {
        width: controlSize.avatar.lg * 2,
        alignItems: 'center',
        justifyContent: 'center',
    },
    metricLabel: {
        ...typeScale.caption,
        fontWeight: fontWeight.semibold,
        color: colors.textMuted,
        textAlign: 'center',
    },
    valuePill: {
        minWidth: controlSize.avatar.md,
        maxWidth: '100%',
        paddingHorizontal: spacing.xs,
        paddingVertical: spacing.xxs,
        borderRadius: radii.sm,
        alignItems: 'center',
    },
    valuePillLeader: { backgroundColor: colors.primaryLight },
    valueText: { ...textStyles.tableCell, color: colors.textSecondary, textAlign: 'center' },
    valueTextLeader: { color: colors.primaryDark, fontWeight: fontWeight.bold },
    valueDetail: {
        ...typeScale.micro,
        color: colors.textMuted,
        textAlign: 'center',
    },
    legend: {
        ...typeScale.micro,
        color: colors.textMuted,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm,
        borderTopWidth: borderWidth.thin,
        borderTopColor: colors.separator,
    },
})
