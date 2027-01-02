import MaterialIcons from '@/components/ui/MaterialIcons'
import { currentSeasonYear as resolveCurrentSeasonYear } from '@pancake/core'
import { useIsFocused , useLocalSearchParams, useRouter } from '@/lib/navigation'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { EmptyState } from '@/components/EmptyState'
import { PlayerAvatar } from '@/components/player/PlayerAvatar'
import { matchupName } from '@/components/player/matchup-name'
import { playerDetailRoute } from '@/components/player/navigation'
import { Card, usePageMetrics } from '@/components/ui'
import { ScreenStatusOverlay, ScreenStatusProvider, useScreenStatusScroll } from '@/components/ui/ScreenStatusOverlay'
import { scrollMetrics } from '@/components/ui/VirtualList'
import { breakpoints, colors, controlSize, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { TextField } from '@/components/ui/TextField'
import styles from './PlayerCompareSection.module.css'
import { useLeagueContext } from '@/contexts/league-context'
import { usePanelActivity } from '@/contexts/panel-activity'
import { useAuth } from '@/hooks/use-auth'
import { useLeagueDay } from '@/hooks/use-league-day'
import { usePlayerSearch } from '@/hooks/use-player-search'
import { useScope } from '@/hooks/use-scope'
import { useRememberedState } from '@/lib/view-memory'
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
const SLOT_ICON = { alignSelf: 'center' as const, marginLeft: spacing.sm }
const TABLE_CARD = { overflow: 'hidden' as const }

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
    inputRef: RefObject<HTMLInputElement | null>
    onQuery: (query: string) => void
    onChoose: () => void
    onChange: () => void
    onCancel: () => void
    onOpen: (player: PlayerRow) => void
}) {
    const name = player ? slotName(player, compact) : ''
    return (
        <div
            className={cx(styles.slot, active && styles.slotActive)}
            role="group"
            aria-label={`Player ${index}`}
        >
            {active ? (
                <>
                    <MaterialIcons
                        name="search"
                        size={controlSize.icon.md}
                        color={colors.primary}
                        style={SLOT_ICON}
                        aria-hidden
                    />
                    <TextField
                        ref={inputRef}
                        className={styles.slotInput}
                        placeholder={`Search player ${index}`}
                        placeholderColor={colors.inputPlaceholder}
                        value={query}
                        onChange={onQuery}
                        autoCorrect={false}
                        autoFocus
                        aria-label={`Search players to compare as player ${index}`}
                    />
                    {player ? (
                        <button
                            type="button"
                            className={styles.slotAction}
                            onClick={onCancel}
                            aria-label={`Cancel replacing ${player.display_name}`}
                        >
                            <span className={styles.slotActionText}>
                                Cancel
                            </span>
                        </button>
                    ) : null}
                </>
            ) : player ? (
                <>
                    <button
                        type="button"
                        className={styles.slotProfile}
                        onClick={() => onOpen(player)}
                        aria-label={`Open ${player.display_name}`}
                    >
                        {compact ? null : (
                            <PlayerAvatar
                                name={player.display_name}
                                nbaId={player.nba_id}
                                size={controlSize.avatar.sm}
                            />
                        )}
                        <div className={styles.slotCopy}>
                            <span className={styles.slotName}>
                                {name}
                            </span>
                            <span className={styles.slotMeta}>
                                {playerLine(player)}
                            </span>
                        </div>
                    </button>
                    <button
                        type="button"
                        className={styles.slotAction}
                        onClick={onChange}
                        aria-label={`Change ${player.display_name}`}
                    >
                        <span className={styles.slotActionText}>
                            Change
                        </span>
                    </button>
                </>
            ) : loading ? (
                <span className={styles.slotEmptyText}>Loading…</span>
            ) : (
                <button
                    type="button"
                    className={styles.slotChoose}
                    onClick={onChoose}
                    aria-label={`Choose player ${index}`}
                >
                    <MaterialIcons
                        name="add"
                        size={controlSize.icon.md}
                        color={colors.primary}
                        aria-hidden
                    />
                    <span className={cx(styles.slotEmptyText, styles.oneLine)}>
                        {`Player ${index}`}
                    </span>
                </button>
            )}
        </div>
    )
}

function cellAccessible(cell: CompareRow['a']): string {
    const partial = cell.partial ? ', partial' : ''
    const detail = cell.detail ? `, ${cell.detail}` : ''
    return `${cell.display}${partial}${detail}`
}

function ValuePill({ cell, leader }: { cell: CompareRow['a']; leader: boolean }) {
    return (
        <div className={cx(styles.valuePill, leader && styles.valuePillLeader)}>
            <span className={cx(styles.valueText, leader && styles.valueTextLeader)}>
                {cell.display}
                {cell.partial ? '*' : ''}
            </span>
            {cell.detail ? (
                <span className={styles.valueDetail}>
                    {cell.detail}
                </span>
            ) : null}
        </div>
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
        <div
            className={styles.row}
            aria-label={`${row.title}: ${nameA} ${cellAccessible(row.a)}, ${nameB} ${cellAccessible(row.b)}, ${result}`}
        >
            <div className={styles.valueColumn}>
                <ValuePill cell={row.a} leader={leader === 'a'} />
            </div>
            <div className={styles.metricColumn}>
                <span className={styles.metricLabel}>
                    {row.label}
                </span>
            </div>
            <div className={styles.valueColumn}>
                <ValuePill cell={row.b} leader={leader === 'b'} />
            </div>
        </div>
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
        <div className={cx(styles.group, divided && styles.groupDivided)}>
            <button
                type="button"
                className={styles.groupHeader}
                onClick={onToggle}
                aria-expanded={open}
                aria-label={`${open ? 'Hide' : 'Show'} ${group.label}`}
            >
                <span className={styles.groupLabel}>{group.label}</span>
                {group.detail ? <span className={styles.groupDetail}>{group.detail}</span> : null}
                <div className={styles.groupSpacer} />
                <MaterialIcons
                    name={open ? 'expand-less' : 'expand-more'}
                    size={controlSize.icon.md}
                    color={colors.textMuted}
                    aria-hidden
                />
            </button>
            {open
                ? group.rows.map((row) => (
                      <CompareRowView key={row.key} row={row} nameA={nameA} nameB={nameB} />
                  ))
                : null}
        </div>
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

function CompareScroll({ ref, padX, checkPicker, children }: {
    ref: RefObject<HTMLDivElement | null>; padX: number; checkPicker: () => void; children: ReactNode
}) {
    const status = useScreenStatusScroll()
    return <div ref={ref} className={styles.screen} onScroll={event => {
        status.onScroll(scrollMetrics(event.currentTarget))
        checkPicker()
    }}>
        <div className={styles.root} style={status.contentStyle({ paddingInline: padX, paddingBottom: spacing.md })}>{children}</div>
    </div>
}

export function PlayerCompareSection({ ignoreLink = false }: { ignoreLink?: boolean }) {
    const route = useLocalSearchParams<{
        section?: string
        a?: string
        b?: string
        p?: string
        pa?: string
        pb?: string
    }>()
    const { push, setParams: updateRoute } = useRouter()
    const focused = useIsFocused()
    const { padX } = usePageMetrics()
    const compact = useWindowDimensions().width < breakpoints.phone
    const { user } = useAuth()
    const { current, currentLeague, online, membershipValidated } = useLeagueContext()
    const leagueId = currentLeague?.id ?? null
    // A plain tab return drops the search string, and a later profile visit unmounts the tab.
    // An explicit comparison still replaces both slots and all periods, including omitted ones.
    const owner = JSON.stringify(['compare', user?.id, current?.id, leagueId])
    const [remembered, remember] = useRememberedState<typeof route>(owner, 'link', {})
    const { a, b, p, pa, pb } = route
    const linked = !ignoreLink && (route.section === 'compare' || a !== undefined || b !== undefined)
    useLayoutEffect(() => {
        if (linked) remember({ a, b, p, pa, pb })
    }, [linked, a, b, p, pa, pb, remember])
    const params = linked ? route : remembered
    const setParams = (next: typeof route) => updateRoute(linked ? next : { ...remembered, ...next })
    const today = useLeagueDay('America/New_York')
    const aId = paramId(params.a)
    const bId = paramId(params.b)
    const chosenIds = useMemo(
        () => [aId, bId].filter((id): id is string => Boolean(id)),
        [aId, bId],
    )
    const emptySlot = !aId ? 'a' : !bId ? 'b' : null
    const [picking, setPicking] = useState<SlotKey | null>(emptySlot)
    const [selection, setSelection] = useState({ aId, bId })
    if (selection.aId !== aId || selection.bId !== bId) {
        setSelection({ aId, bId })
        setPicking(emptySlot)
    }
    const pickerInput = useRef<HTMLInputElement>(null)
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
    // A clean version check keeps the same verified choices. A dirty or replaced page is still loading.
    const pickerBusy = picker.results.loading || picker.results.preview || (picker.results.isSnapshot && !picker.results.refreshing)
    const pickerDisabled = !canSearch || !online || pickerBusy || Boolean(picker.results.error)

    // Leaving for Browse cancels a saved page's deferred check. Resume it on return
    // rather than leaving visible choices disabled for another background delay.
    const panelActive = usePanelActivity()
    const { refreshIfChanged } = picker.results
    const checking = online && picker.results.loading && !picker.results.preview && pickerRows.length > 0
    const pickerVisit = useRef({ active: panelActive, checking })
    useEffect(() => {
        const previous = pickerVisit.current
        pickerVisit.current = { active: panelActive, checking: panelActive ? checking : previous.checking }
        if (panelActive && !previous.active && previous.checking && checking) refreshIfChanged()
    }, [panelActive, checking, refreshIfChanged])

    const scrollerRef = useRef<HTMLDivElement>(null)
    const pickerListRef = useRef<HTMLDivElement>(null)
    const loadMorePickerRef = useRef<() => void>(() => {})
    const loadMorePicker = () => {
        if (
            !picking ||
            pickerDisabled ||
            picker.results.refreshing ||
            picker.results.loadingMore
        )
            return
        const list = pickerListRef.current
        const scroller = scrollerRef.current
        if (!list || !scroller || list.offsetHeight <= 0 || scroller.clientHeight <= 0) return
        // The list's bottom edge, measured from the top of the visible scroll area.
        const bottom = list.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top
        if (bottom - scroller.clientHeight > PICKER_LOAD_MORE_DISTANCE) return
        void picker.results.loadMore()
    }
    loadMorePickerRef.current = loadMorePicker
    const checkPicker = useCallback(() => loadMorePickerRef.current(), [])
    // Check again whenever the scroller or the list changes size, as the layout callbacks did.
    useEffect(() => {
        if (!picking || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(checkPicker)
        if (scrollerRef.current) observer.observe(scrollerRef.current)
        if (pickerListRef.current) observer.observe(pickerListRef.current)
        return () => observer.disconnect()
    }, [picking, checkPicker])
    // Reactivating the panel enables its controls before the cached page's refresh starts. Page on completion, not activation.
    useLayoutEffect(checkPicker, [checkPicker, picker.results.players.length, picker.results.loading, picker.results.refreshing, picker.results.loadingMore])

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
    } = useComparePlayerData(aId, leagueId, canSearch && Boolean(aId), panelActive)
    const {
        data: playerDataB,
        loading: playerLoadingB,
        error: playerErrorB,
        retry: retryPlayerB,
    } = useComparePlayerData(bId, leagueId, canSearch && Boolean(bId), panelActive)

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
    const coverageScope = useScope('compare-coverage', leagueId, coverageKey, coverageAttempt)
    const requestedCoverage = useRef<ReturnType<typeof coverageScope.latest>>(undefined)
    useEffect(() => {
        const years = coverageKey ? coverageKey.split(',').map(Number) : []
        if (!panelActive || !leagueId || years.length === 0 || requestedCoverage.current?.live()) return
        const ticket = coverageScope.latest()
        requestedCoverage.current = ticket
        setCoverageError(null)
        loadCompareCoverage(leagueId, years)
            .then((next) => {
                ticket.commit(() => setCoverage((previous) => ({ ...previous, ...next })))
            })
            .catch((error: unknown) => {
                ticket.commit(() => {
                    setCoverageError(error instanceof Error ? error : new Error(String(error)))
                })
            })
    }, [leagueId, coverageKey, coverageScope, panelActive])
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
        <ScreenStatusProvider>
        <CompareScroll ref={scrollerRef} padX={padX} checkPicker={checkPicker}>
            <div className={styles.stickySlots}>
                <div className={styles.slotsRow}>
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
                </div>
            </div>
            <div
                data-testid="compare-picker-content"
                className={styles.content}
            >
                {picking ? (
                    <div className={styles.pickerCard} data-testid="compare-picker-card">
                        <Card padding="xs" elevated="none">
                            <div
                                ref={pickerListRef}
                                data-testid="compare-picker-list"
                                className={styles.pickerList}
                                aria-busy={online && pickerBusy && !picker.results.error}
                            >
                                {pickerRows.map((player) => (
                                    <button
                                        type="button"
                                        key={player.id}
                                        className={styles.resultRow}
                                        disabled={pickerDisabled}
                                        onClick={() => choosePlayer(picking, player)}
                                        aria-label={`Compare ${player.display_name}`}
                                    >
                                        <PlayerAvatar
                                            name={player.display_name}
                                            nbaId={player.nba_id}
                                            size={controlSize.avatar.sm}
                                        />
                                        <div className={styles.resultCopy}>
                                            <span className={styles.resultName}>
                                                {player.display_name}
                                            </span>
                                            <span className={styles.resultMeta}>
                                                {`${playerLine(player)} · ${formatStat(player.avg_fantasy_points)} FP`}
                                            </span>
                                        </div>
                                    </button>
                                ))}
                                {picker.results.error && online ? (
                                    <EmptyState
                                        message={pickerRows.length ? "Players could not refresh." : "Players could not load."}
                                        description={picker.results.error.message}
                                        actionLabel="Retry"
                                        onAction={() => {
                                            picker.results.retry()
                                        }}
                                        fullScreen={false}
                                    />
                                ) : !online ? (
                                    <EmptyState
                                        message={pickerRows.length ? "Offline. Saved results may be out of date." : "Offline. No player results."}
                                        description="Reconnect to search players."
                                        fullScreen={false}
                                    />
                                ) : pickerRows.length === 0 ? (
                                    <EmptyState message={pickerBusy ? 'Loading players…' : 'No players found.'} fullScreen={false} />
                                ) : null}
                                {picker.results.loadingMore ? (
                                    <span
                                        className={styles.pickerLoadingText}
                                        aria-live="polite"
                                    >
                                        Loading more players…
                                    </span>
                                ) : null}
                            </div>
                        </Card>
                    </div>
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
                        <div className={styles.periodBar}>
                            {separate ? (
                                <>
                                    <div className={styles.periodRow}>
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
                                    </div>
                                    <button
                                        type="button"
                                        className={cx(styles.separateToggle, separate && styles.separateToggleOn)}
                                        onClick={toggleSeparate}
                                        role="switch"
                                        aria-checked={separate}
                                        aria-label="Separate periods"
                                    >
                                        <div className={cx(styles.toggleIndicator, separate && styles.toggleIndicatorOn)}>
                                            {separate ? (
                                                <MaterialIcons
                                                    name="check"
                                                    size={controlSize.icon.sm}
                                                    color={colors.onAccent}
                                                    aria-hidden
                                                />
                                            ) : null}
                                        </div>
                                        <span className={cx(styles.separateText, separate && styles.separateTextOn)}>
                                            Separate periods
                                        </span>
                                    </button>
                                </>
                            ) : (
                                <div className={styles.periodRow}>
                                    <PlayerPeriodControl
                                        period={sharedPeriod}
                                        seasons={seasonChoices}
                                        today={today}
                                        label="Period"
                                        onChange={setSharedPeriod}
                                    />
                                    <button
                                        type="button"
                                        className={cx(styles.separateToggle, separate && styles.separateToggleOn)}
                                        onClick={toggleSeparate}
                                        role="switch"
                                        aria-checked={separate}
                                        aria-label="Separate periods"
                                    >
                                        <div className={cx(styles.toggleIndicator, separate && styles.toggleIndicatorOn)}>
                                            {separate ? (
                                                <MaterialIcons
                                                    name="check"
                                                    size={controlSize.icon.sm}
                                                    color={colors.onAccent}
                                                    aria-hidden
                                                />
                                            ) : null}
                                        </div>
                                        <span className={cx(styles.separateText, separate && styles.separateTextOn)}>
                                            Separate periods
                                        </span>
                                    </button>
                                </div>
                            )}
                        </div>

                        {spans ? (
                            <div className={styles.coverage}>
                                {spans.shared.span || spans.shared.detail || spans.shared.note ? (
                                    <span className={styles.coverageShared}>
                                        {[spans.shared.span, spans.shared.detail]
                                            .filter(Boolean)
                                            .join(' · ')}
                                        {spans.shared.note ? (
                                            <span className={styles.spanNoteInline}>
                                                {`${spans.shared.span || spans.shared.detail ? ' · ' : ''}${spans.shared.note}`}
                                            </span>
                                        ) : null}
                                    </span>
                                ) : null}
                                <div className={styles.spanRow}>
                                    {[spans.a, spans.b].map((column, index) => (
                                        <div
                                            key={index}
                                            className={styles.spanColumn}
                                            aria-label={[
                                                `Player ${index + 1}`,
                                                column.span,
                                                column.detail,
                                                column.note,
                                            ]
                                                .filter(Boolean)
                                                .join(', ')}
                                        >
                                            <span className={styles.spanText}>{column.span}</span>
                                            {column.detail ? (
                                                <span className={styles.spanDetail}>{column.detail}</span>
                                            ) : null}
                                            {column.note ? (
                                                <span className={styles.spanNote}>{column.note}</span>
                                            ) : null}
                                        </div>
                                    ))}
                                </div>
                            </div>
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
                            <Card padding="none" elevated="none" style={TABLE_CARD}>
                                {summary ? (
                                    <div className={styles.summaryRow}>
                                        <span
                                            className={styles.summaryText}
                                            aria-label={summaryLabel}
                                        >
                                            {summary}
                                        </span>
                                    </div>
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
                                    <span className={styles.legend}>
                                        * Stat recorded in fewer games than GP
                                    </span>
                                ) : null}
                            </Card>
                        ) : null}
                    </>
                ) : null}
            </div>
        </CompareScroll>
        <ScreenStatusOverlay>
            {showComparison && !online ? <span className={styles.offlineNote}>Offline. Stats may be out of date.</span> : null}
        </ScreenStatusOverlay>
        </ScreenStatusProvider>
    )
}
