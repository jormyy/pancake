import { STATS_WINDOW_OPTIONS, statsWindowDays, statsWindowLabel } from '@/lib/stats-window'
import { deferredPlayerDetail } from '@/lib/deferred-screens'
import { sessionGeneration } from '@/lib/session-cache-registry'
import { TabEntryContext } from '@/contexts/kept-tab'
import { readScreenSection, saveScreenSection } from '@/lib/screen-section'
import { ListHeader } from '@/components/ui/ListHeader'
import { useScrollRestoration } from '@/lib/scroll-restoration'
import { ScreenStatusOverlay, ScreenStatusProvider, useScreenStatusScroll } from '@/components/ui/ScreenStatusOverlay'
import { useIsFocused , useLocalSearchParams, useRouter } from '@/lib/navigation'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { VirtualList } from '@/components/ui/VirtualList'
import { TextField } from '@/components/ui/TextField'
import { type OwnedEntry } from '@/lib/roster'
import { useLeagueContext } from '@/contexts/league-context'
import { colors, componentTokens, spacing, table } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './players.module.css'
import { EmptyState } from '@/components/EmptyState'
import { playerDetailRoute } from '@/components/player/navigation'
import { PlayerSearchItem } from '@/components/PlayerSearchItem'
import { TeamLogo } from '@/components/TeamLogo'
import { NoLeagueState } from '@/components/NoLeagueState'
import { Card, FilterSelect, MultiSelect, Page, PageHeader, SegmentedControl, usePageMetrics } from '@/components/ui'
import { Badge } from '@/components/ui/Badge'
import { SectionBand } from '@/components/ui/SectionBand'
import { Sheet } from '@/components/ui/Sheet'
import { RetainedPanel } from '@/components/ui/RetainedPanel'
import { NBA_TEAM_OPTIONS } from '@/constants/nba'

import { usePlayerSearch, useVisiblePlayerRows, SORT_OPTIONS } from '@/hooks/use-player-search'
import { useSavedPlayers, type SavedPlayersState } from '@/hooks/use-saved-players'
import { useAuth } from '@/hooks/use-auth'
import { STAT_COLUMN_SORT, defaultPlayerSortDir, playerSortDirLabel, type PlayerSearchSortMode } from '@/lib/player-search-sort'
import {
    PLAYER_AVAILABILITY_FILTERS,
    PLAYER_CLASS_FILTERS,
    PLAYER_DRAFT_AGE_FILTERS,
    PLAYER_HEALTH_FILTERS,
    PLAYER_PLAYING_FILTERS,
    PLAYER_POSITION_FILTERS,
    PLAYER_SAVED_AVAILABILITY_FILTERS,
    playerAverageLabel,
    playerSeasonFilterOptions,
} from '@/lib/player-search-state'

import { currentSeasonYear } from '@/lib/shared/season'
import { useQuickAdd, type PickupClaimSelection } from '@/hooks/use-quick-add'
import { QuickAddModals } from '@/components/QuickAddModals'
import { rosterLimits } from '@/lib/roster-capacity'
import { PlayerRow } from '@/lib/players'
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { readsAllowed } from '@/lib/lifecycle'
import { WaiversSection } from '@/components/waivers/WaiversSection'
import { DynastyHub } from '@/components/dynasty/DynastyHub'
import { PlayerCompareSection } from '@/components/players/PlayerCompareSection'

const SEASON_YEAR = currentSeasonYear()
const SEASON_FILTERS = playerSeasonFilterOptions(SEASON_YEAR)
const TABLE_COLUMNS = ['FP', 'MIN', 'PTS', 'REB', 'AST', 'STL', 'BLK', '3PM', 'TO', 'GP']
const STAT_LABELS: Record<string, string> = {
    FP: 'Fantasy points', PTS: 'Points', REB: 'Rebounds', AST: 'Assists', STL: 'Steals',
    BLK: 'Blocks', '3PM': 'Three-pointers made', TO: 'Turnovers', GP: 'Games played', MIN: 'Minutes',
}

const TABLE_HEADER = { paddingLeft: spacing.sm, paddingRight: spacing.sm, borderTopWidth: 1, borderColor: colors.borderLight }
const STATS_GROUP = { width: componentTokens.playerRow.statCount * table.statColWidth }
const LIST_CARD = { flex: 1, minHeight: 0, overflow: 'hidden' } as const
const EMPTY_CONTENT = { flexGrow: 1 }
const EMPTY_OWNED_MAP = new Map<string, OwnedEntry>()
const EMPTY_WAIVER_IDS = new Set<string>()
const renderTeamLogo = (team: string) => <TeamLogo team={team} size={20} fallback={false} />

function PlayerTableHeader({
    activeSort,
    sortDir,
    onColumnSort,
}: {
    activeSort?: PlayerSearchSortMode
    sortDir?: 'asc' | 'desc'
    onColumnSort?: (mode: PlayerSearchSortMode) => void
}) {
    return (
        <ListHeader interactive style={TABLE_HEADER}>
            <div className={styles.tableHeaderCardRow}>
                <div className={styles.tableHeaderHeadshotSpacer} />
                <span className={styles.tableHeaderPlayer}>Player</span>
                <div className={styles.tableHeaderStatsGroup} style={STATS_GROUP}>
                    {TABLE_COLUMNS.map((column) => {
                        const mode = STAT_COLUMN_SORT[column]
                        const active = mode != null && activeSort === mode
                        const disabled = mode == null || !onColumnSort
                        return (
                            <button
                                type="button"
                                key={column}
                                className={styles.tableHeaderStatBtn}
                                onClick={() => mode && onColumnSort?.(mode)}
                                disabled={disabled}
                                aria-selected={active}
                                aria-label={mode
                                    ? `Sort by ${STAT_LABELS[column] ?? column}${active && sortDir ? (sortDir === 'asc' ? ', ascending' : ', descending') : ''}`
                                    : STAT_LABELS[column] ?? column}
                            >
                                <span className={cx(styles.tableHeaderStat, active && styles.tableHeaderStatActive)}>
                                    {column}{active && sortDir ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                                </span>
                            </button>
                        )
                    })}
                </div>
            </div>
            <div className={styles.tableHeaderActionSpacer} />
            <div className={styles.tableHeaderActionSpacer} />
        </ListHeader>
    )
}

function PlayerSearchSection({
    mode = 'browse',
    savedPlayers,
    onBrowsePlayers,
}: {
    mode?: 'browse' | 'saved'
    savedPlayers: SavedPlayersState
    onBrowsePlayers?: () => void
}) {
    const isSavedMode = mode === 'saved'
    const statusScroll = useScreenStatusScroll()
    const { push } = useRouter()
    const { user, loading: authLoading } = useAuth()
    const { memberships, current, currentLeague, loading: leagueLoading, online, membershipValidated } = useLeagueContext()
    const focused = useIsFocused()
    const { width } = useWindowDimensions()
    const leagueId = currentLeague?.id ?? null

    const searchEnabled = membershipValidated && !!user && !!current?.id && !!leagueId && (!isSavedMode || savedPlayers.savedIdList.length > 0)
    const { padX } = usePageMetrics()
    const showStatTable = width >= 1180
    const [filtersOpen, setFiltersOpen] = useState(false)

    const search = usePlayerSearch(leagueId, EMPTY_OWNED_MAP, EMPTY_WAIVER_IDS, current?.id, {
        enabled: searchEnabled,
        online,
        focused,
        ownerId: user?.id,
        memoryKey: JSON.stringify([user?.id, current?.id, leagueId, mode]),
        initialLiveStats: true,
        scoringSettings: currentLeague?.scoring_settings,
        ...(isSavedMode ? { includePlayerIds: savedPlayers.savedIdList, defaultAvailability: 'all' as const } : {}),
    })
    const { draftAgeBefore, setDraftAgeBefore } = search.toggles
    const refreshSearchView = search.refresh
    const playerSupportForLeague = search.support
    const ownedMap = playerSupportForLeague?.ownedMap ?? EMPTY_OWNED_MAP
    const waiverIds = playerSupportForLeague?.waiverIds ?? EMPTY_WAIVER_IDS
    const playerSupportFetchLoading = search.results.loading
    const playerSupportRefreshing = search.results.refreshing
    const playerSupportError = search.results.error
    const supportSnapshot = search.results.isSnapshot
    const playerSupportLoading = !!leagueId && playerSupportFetchLoading && !playerSupportForLeague
    const playerSupportReady = !leagueId || Boolean(playerSupportForLeague)
    const transactionState = playerSupportForLeague?.transactionState ?? null
    const refreshPlayerSupport = useCallback(async () => { await refreshSearchView(true) }, [refreshSearchView])
    const previousRows = search.results.previousRows
    const preview = search.results.preview
    const windowStats = previousRows ? search.results.previousWindow : search.statsWindow.days !== null
    const liveRows = useVisiblePlayerRows(previousRows ?? search.results.players, leagueId, search.season.value,
        currentLeague?.scoring_settings, {
            enabled: focused && online && membershipValidated && !filtersOpen,
            ownerKey: JSON.stringify([user?.id, current?.id, leagueId]),
            initialTotals: search.results.totalsSnapshot,
        })
    const visibleRows = useMemo(
        () => (isSavedMode ? liveRows.rows.filter((player) => savedPlayers.savedIds.has(player.id)) : liveRows.rows),
        [isSavedMode, liveRows.rows, savedPlayers.savedIds],
    )
    const resultsHost = useRef<HTMLDivElement>(null)
    const firstRow = useRef<HTMLDivElement>(null)
    const firstId = visibleRows[0]?.id
    // VirtualList skips offscreen layout. Give its cells the measured player stride
    // before restoring scroll, or each skipped row moves the first frame of Back.
    useLayoutEffect(() => {
        const height = firstRow.current?.offsetHeight
        if (height) resultsHost.current?.style.setProperty('--player-result-height', `${height}px`)
    }, [firstId, width, focused])
    const scrollRestoration = useScrollRestoration(JSON.stringify([sessionGeneration(), mode, 'players', user?.id, current?.id, leagueId, search.search.query, search.season.value, search.statsWindow.days, search.sort.mode, search.sort.dir, search.availabilityFilter.value, search.position.value, search.teamPicker.selectedTeams, search.playing.value, search.health.value, search.toggles]), search.results.listRef, true)
    const restoredPadding = Math.max(spacing.none, scrollRestoration.restoredSpace - statusScroll.paddingBottom)
    const retrySearch = search.results.retry
    const refreshSaved = savedPlayers.refresh
    const refreshPlayers = useCallback(() => {
        if (isSavedMode) void refreshSaved()
        const support = refreshPlayerSupport()
        retrySearch()
        return support
    }, [isSavedMode, refreshSaved, retrySearch, refreshPlayerSupport])

    const handleColumnSort = (mode: PlayerSearchSortMode) => {
        if (search.sort.mode === mode) {
            search.sort.setDir((dir) => (dir === 'asc' ? 'desc' : 'asc'))
        } else {
            search.sort.setMode(mode)
            search.sort.setDir('desc')
        }
    }
    const openClaim = useCallback((player: Pick<PlayerRow, 'id'>, selection?: PickupClaimSelection) => {
        if (selection) push({ pathname: '/(modals)/claim-player', params: { playerId: player.id, ...selection } })
        else push(`/(modals)/claim-player?playerId=${player.id}`)
    }, [push])
    const limits = useMemo(() => rosterLimits(currentLeague), [currentLeague])
    const quickAdd = useQuickAdd({
        memberId: current?.id,
        leagueId,
        onChanged: refreshPlayerSupport,
        transactionState,
        limits,
        onClaimInstead: openClaim,
    })
    const availabilityUpdating = supportSnapshot || playerSupportFetchLoading || playerSupportRefreshing || Boolean(playerSupportError)
    const membershipPending = !membershipValidated || !savedPlayers.verified
    const cleanBrowseCheck = !isSavedMode && playerSupportRefreshing && !playerSupportFetchLoading && !playerSupportError
    const addDisabled = preview || !membershipValidated || (online && (
        (availabilityUpdating && !cleanBrowseCheck) || (isSavedMode && membershipPending)
    ))
    const coldSave = !isSavedMode && savedPlayers.loading && !savedPlayers.error
    const saveDisabled = !online || !membershipValidated || (!savedPlayers.verified && !coldSave) || availabilityUpdating
    const addBlockedReason = quickAdd.addBlockedReason
    const { handleAdd: quickAddHandleAdd, handleClaim: quickAddHandleClaim } = quickAdd
    const handleAddPlayer = useCallback((player: PlayerRow) => {
        if (addDisabled) return
        if (playerSupportForLeague?.pendingClaimIds.has(player.id)) push('/players?section=waivers')
        else if (waiverIds.has(player.id)) void quickAddHandleClaim(player)
        else void quickAddHandleAdd(player)
    }, [addDisabled, waiverIds, playerSupportForLeague?.pendingClaimIds, push, quickAddHandleClaim, quickAddHandleAdd])
    const handleOpenPlayer = useCallback((player: PlayerRow) => {
        push(playerDetailRoute(player, !ownedMap.has(player.id)))
    }, [push, ownedMap])
    const handlePreparePlayer = useCallback(() => {
        if (readsAllowed()) void deferredPlayerDetail.preload().catch(() => undefined)
    }, [])
    const toggleSave = savedPlayers.toggleSave
    const handleToggleSave = useCallback((player: PlayerRow) => {
        void toggleSave(player.id)
    }, [toggleSave])
    const renderPlayerItem = useCallback(({ item, index }: { item: PlayerRow; index: number }) => (
        <PlayerSearchItem
            item={item}
            rowRef={index === 0 ? firstRow : undefined}
            currentMemberId={current?.id}
            ownedMap={ownedMap}
            waiverIds={waiverIds}
            waiverClearsAt={playerSupportForLeague?.waiverClearsAt.get(item.id) ?? null}
            claimPending={playerSupportForLeague?.pendingClaimIds.has(item.id) ?? false}
            isAdding={quickAdd.adding === item.id}
            addDisabled={addDisabled}
            preview={preview}
            checking={playerSupportRefreshing || preview}
            saved={savedPlayers.savedIds.has(item.id)}
            saveDisabled={saveDisabled || savedPlayers.pendingIds.has(item.id) || (membershipPending && savedPlayers.savedIds.has(item.id))}
            onToggleSave={handleToggleSave}
            statMode={windowStats ? 'window' : 'season'}
            showStats={showStatTable}
            animate={false}
            addBlockedReason={addBlockedReason}
            onAdd={handleAddPlayer}
            onClick={handleOpenPlayer}
            onPrepare={handlePreparePlayer}
        />
    ), [windowStats, current?.id, addDisabled, saveDisabled, membershipPending, preview, playerSupportRefreshing, ownedMap, waiverIds, playerSupportForLeague?.waiverClearsAt, playerSupportForLeague?.pendingClaimIds, quickAdd.adding, savedPlayers.savedIds, savedPlayers.pendingIds, handleToggleSave, showStatTable, addBlockedReason, handleAddPlayer, handleOpenPlayer, handlePreparePlayer])
    const showInitialShell = authLoading || (leagueLoading && memberships.length === 0)
    const hasNoSavedPlayers = isSavedMode && savedPlayers.savedIdList.length === 0
    const resultCount = hasNoSavedPlayers ? 0 : visibleRows.length
    // This counts the rows on screen, not all bookmarks. An empty snapshot cannot yet confirm zero.
    const countPending = previousRows || (isSavedMode && (!membershipValidated || (!savedPlayers.verified && resultCount === 0)))
        || (resultCount === 0 && !hasNoSavedPlayers && (search.results.loading || search.results.isSnapshot))
    const resultCountLabel = countPending
        ? ''
        : `${resultCount}${search.activeFilterCount > 0 ? ' filtered' : ''} player${resultCount === 1 ? '' : 's'}`
    const waiverLine = transactionState
        ? transactionState.waiverMode === 'faab'
            ? `$${transactionState.faabBalance} FAAB`
            : 'Rolling waivers'
        : ''
    const averageLabel = search.statsWindow.days === null
        ? playerAverageLabel(visibleRows[0]?.stats_season_year)
        : statsWindowLabel(search.statsWindow.range)
    const summaryLoading = isSavedMode && membershipPending
        ? savedPlayers.loading
        : !playerSupportReady || (visibleRows.length === 0 && search.results.loading)
    const addsLine = transactionState && transactionState.weeklyAddCount != null
        ? `${transactionState.weeklyAddCount}/${transactionState.weeklyAddLimit ?? '∞'} adds`
        : ''
    const summaryLine = [resultCountLabel, addsLine, waiverLine].filter(Boolean).join(' · ')
    const availabilityOptions = isSavedMode ? PLAYER_SAVED_AVAILABILITY_FILTERS : PLAYER_AVAILABILITY_FILTERS
    const listLabel = previousRows ? 'Previous results' : isSavedMode
        ? (search.availabilityFilter.value === 'free_agents' ? 'Saved free agents' : 'Saved players')
        : (PLAYER_AVAILABILITY_FILTERS.find((option) => option.key === search.availabilityFilter.value)?.label ?? 'Players')
    const filterControls = (variant: 'chip' | 'field') => (
        <>
            <FilterSelect
                variant={variant}
                label="Availability"
                value={search.availabilityFilter.value}
                options={availabilityOptions}
                onChange={search.availabilityFilter.setValue}
            />
            <FilterSelect
                variant={variant}
                label="Position"
                value={search.position.value}
                options={PLAYER_POSITION_FILTERS}
                onChange={search.position.setValue}
            />
            <MultiSelect
                variant={variant}
                label="Team"
                options={NBA_TEAM_OPTIONS}
                selected={search.teamPicker.selectedTeams}
                onChange={search.teamPicker.setSelectedTeams}
                pluralLabel="teams"
                clearAccessibilityLabel="Clear teams"
                renderLeading={renderTeamLogo}
            />
            <FilterSelect
                variant={variant}
                label="Health"
                value={search.health.value}
                options={PLAYER_HEALTH_FILTERS}
                onChange={search.health.setValue}
            />
            <FilterSelect
                variant={variant}
                label="Game today"
                value={search.playing.value}
                options={PLAYER_PLAYING_FILTERS}
                onChange={search.playing.setValue}
            />
            <FilterSelect
                variant={variant}
                label="Experience"
                value={search.toggles.rookiesOnly ? 'rookies' : 'all'}
                options={PLAYER_CLASS_FILTERS}
                onChange={(value) => search.toggles.setRookiesOnly(value === 'rookies')}
            />
            {search.draftAgeAvailable ? <FilterSelect
                variant={variant}
                label="Draft Age"
                value={String(draftAgeBefore ?? 'all')}
                options={PLAYER_DRAFT_AGE_FILTERS}
                onChange={value => setDraftAgeBefore(value === 'all' ? null : Number(value))}
            /> : null}
            {draftAgeBefore != null ? (
                <span className={cx(styles.sortDirText, styles.draftOrder)}>Youngest at draft first</span>
            ) : <FilterSelect
                variant={variant}
                label="Sort"
                value={search.sort.mode}
                options={SORT_OPTIONS}
                onChange={(value) => {
                    search.sort.setMode(value)
                    search.sort.setDir(defaultPlayerSortDir(value))
                }}
            />}
            {search.availabilityFilter.value !== 'mine' ? <FilterSelect
                variant={variant}
                label="Statistics"
                value={String(search.statsWindow.days ?? 'season')}
                options={STATS_WINDOW_OPTIONS}
                onChange={(value) => { search.statsWindow.setDays(statsWindowDays(value)); search.season.setValue(null) }}
            /> : null}
            {search.statsWindow.days === null ? <FilterSelect
                variant={variant}
                label="Season"
                value={String(search.season.value ?? 'auto')}
                options={SEASON_FILTERS}
                onChange={(value) => search.season.setValue(value === 'auto' ? null : Number(value))}
            /> : null}
        </>
    )
    const notice = visibleRows.length > 0 && (!online || playerSupportError)
    const saveError = !hasNoSavedPlayers ? savedPlayers.error : null
    const listError = search.results.error ?? playerSupportError
    const listIsInitialLoading = !listError && (playerSupportLoading || availabilityUpdating || !playerSupportReady
        || search.results.loading || search.results.refreshing || search.results.isSnapshot)

    if (showInitialShell) {
        return <div className={styles.container} />
    }
    if (!user) return <NoLeagueState />
    if (memberships.length === 0 || !current || !leagueId) return <NoLeagueState />

    return (
        <div className={styles.container}>
          <div className={styles.contentWrap}>
            <div className={styles.toolbar} style={{ paddingInline: padX }}>
                <div className={styles.summaryRow} aria-busy={summaryLoading}>
                    <span className={styles.summaryText}>{summaryLine}</span>
                    {addBlockedReason ? (
                        <div className={styles.addLimit} data-testid="add-limit-notice" role="status" aria-live="polite">
                            <Badge size="status" variant="soft" color={colors.dangerLight} textColor={colors.dangerDark} label="Add limit reached" aria-label={addBlockedReason} />
                        </div>
                    ) : null}
                </div>
                <div className={styles.toolbarRow} aria-hidden={filtersOpen}>
                    <TextField
                        className={styles.searchInput}
                        placeholder={isSavedMode ? 'Search saved players...' : 'Search players...'}
                        placeholderColor={colors.inputPlaceholder}
                        value={search.search.query}
                        onChange={search.search.setQuery}
                        autoCorrect={false}
                        aria-label={isSavedMode ? 'Search saved players' : 'Search players'}
                    />
                    <button
                        type="button"
                        className={cx(styles.filterButton, search.activeFilterCount > 0 && styles.filterButtonActive)}
                        onClick={() => setFiltersOpen(true)}
                        aria-label="Show filters"
                    >
                        <span className={cx(styles.filterButtonText, search.activeFilterCount > 0 && styles.filterButtonTextActive)}>Filters</span>
                        {search.activeFilterCount > 0 ? (
                            <div className={styles.filterCountDot}>
                                <span className={styles.filterCountDotText}>{search.activeFilterCount}</span>
                            </div>
                        ) : null}
                    </button>
                    {search.activeFilterCount > 0 ? (
                        <button type="button" onClick={search.clearAllFilters} className={styles.clearButton} aria-label="Clear all filters">
                            <span className={styles.clearButtonText}>Clear</span>
                        </button>
                    ) : null}
                </div>
            </div>

            <Sheet visible={filtersOpen} title="Filters" onClose={() => setFiltersOpen(false)}>
                <div className={styles.sheetFields}>
                    {filterControls('field')}
                    {draftAgeBefore == null ? <button
                        type="button"
                        className={cx(styles.sortDirButton, styles.sortDirInSheet)}
                        disabled={search.sort.mode === 'dynasty'}
                        onClick={() => search.sort.setDir((dir) => dir === 'asc' ? 'desc' : 'asc')}
                    >
                        <span className={styles.sortDirText}>{playerSortDirLabel(search.sort.mode, search.sort.dir)}</span>
                    </button> : null}
                </div>
                <div className={styles.sheetActions}>
                    {search.activeFilterCount > 0 ? (
                        <button type="button" onClick={search.clearAllFilters} className={styles.sheetClear} aria-label="Clear all filters">
                            <span className={styles.clearButtonText}>Clear all</span>
                        </button>
                    ) : null}
                    <button type="button" onClick={() => setFiltersOpen(false)} className={styles.sheetDone}>
                        <span className={styles.sheetDoneText}>{resultCountLabel ? `Show ${resultCountLabel}` : 'Show players'}</span>
                    </button>
                </div>
            </Sheet>

            <div ref={resultsHost} className={styles.results} style={{ paddingInline: padX }} aria-busy={listIsInitialLoading || search.results.loadingMore}>
                <Card padding="none" elevated="none" style={LIST_CARD}>
                    <SectionBand label={listLabel} detail={previousRows ? null : <span className={styles.bandDetail}>{draftAgeBefore == null ? averageLabel : `Drafted before ${draftAgeBefore}`}</span>} />
                    <VirtualList
                        {...scrollRestoration}
                        className={styles.list}
                        contentClassName={styles.playerCells}
                        onScroll={event => {
                            statusScroll.onScroll(event)
                            scrollRestoration.onScroll({ ...event, trailingSpace: statusScroll.paddingBottom })
                        }}
                        ref={search.results.listRef}
                        data={hasNoSavedPlayers ? [] : visibleRows}
                        keyExtractor={(p: PlayerRow) => p.id}
                        contentContainerStyle={statusScroll.contentStyle((hasNoSavedPlayers || visibleRows.length === 0) && !listIsInitialLoading
                            ? EMPTY_CONTENT : restoredPadding > 0 ? { paddingBottom: restoredPadding } : undefined)}
                        ListHeaderComponent={showStatTable ? (
                            draftAgeBefore == null
                                ? <PlayerTableHeader activeSort={search.sort.mode} sortDir={search.sort.dir} onColumnSort={handleColumnSort} />
                                : <PlayerTableHeader />
                        ) : null}
                        renderItem={renderPlayerItem}
                        ListEmptyComponent={
                            hasNoSavedPlayers
                                ? !online
                                  ? <EmptyState message="Offline. No saved player results." description="Reconnect to load saved players." fullScreen={false} />
                                  : savedPlayers.loading || (!savedPlayers.verified && !savedPlayers.error)
                                  ? <EmptyState message="Loading saved players…" fullScreen={false} />
                                  : savedPlayers.error
                                    ? <EmptyState message="Saved players could not load." description={savedPlayers.error} actionLabel="Retry" onAction={() => { void savedPlayers.refresh() }} fullScreen={false} />
                                    : <EmptyState message="No saved players yet." description="Tap the bookmark on any player in the Players tab to save them here." actionLabel={onBrowsePlayers ? 'Browse players' : undefined} onAction={onBrowsePlayers} fullScreen={false} />
                                : !online
                                  ? <EmptyState message="Offline. No saved player results." description="Reconnect to load this search." fullScreen={false} />
                                  : listError
                                    ? <EmptyState message="Players could not load." description={listError.message} actionLabel="Retry" onAction={() => { void refreshPlayers() }} fullScreen={false} />
                                  : listIsInitialLoading
                                    ? <EmptyState message="Loading players…" fullScreen={false} />
                                  : search.activeFilterCount > 0
                                    ? <EmptyState message={isSavedMode ? 'No saved players match these filters.' : 'No players match these filters.'} actionLabel="Change filters" onAction={() => setFiltersOpen(true)} fullScreen={false} />
                                  : search.search.query.trim()
                                    ? <EmptyState message={isSavedMode ? `No saved players match "${search.search.query.trim()}".` : `No players match "${search.search.query.trim()}".`} actionLabel="Clear search" onAction={() => search.search.setQuery('')} fullScreen={false} />
                                  : search.availabilityFilter.value === 'free_agents'
                                    ? <EmptyState message="No free agents right now." description="Every player is on a roster or on waivers." actionLabel="Show all players" onAction={() => search.availabilityFilter.setValue('all')} fullScreen={false} />
                                  : <EmptyState message="No players found." fullScreen={false} />
                        }
                        endReachedKey={search.results.nextPageKey}
                        onEndReached={hasNoSavedPlayers || search.results.loadingMore ? undefined : search.results.loadMore}
                        onEndReachedThreshold={0.3}
                        ListFooterComponent={
                            <div className={styles.pageProgress}>
                                <span className={styles.freshnessText} aria-live="polite">{!hasNoSavedPlayers && search.results.loadingMore ? 'Loading more players…' : ''}</span>
                            </div>
                        }
                    />
                </Card>
            </div>
          </div>
            <ScreenStatusOverlay>
                {saveError || notice ? <>
                    {saveError ? (
                        <div role="alert" className={styles.saveError}>
                            {saveError}
                            {online && !savedPlayers.verified ? (
                                <button type="button" className={styles.freshness} disabled={savedPlayers.loading} onClick={() => { void refreshSaved() }}>Retry saved players</button>
                            ) : null}
                        </div>
                    ) : null}
                    {notice && <button
                        type="button"
                        aria-label="Refresh player data"
                        disabled={!online || search.results.refreshing}
                        onClick={() => { void refreshPlayers() }}
                        className={styles.freshness}
                    >
                        <span className={styles.freshnessText} aria-live="polite">
                            {!online ? 'Offline. Saved player results may be out of date.'
                                : 'Player refresh failed. Saved results may be out of date. Tap to retry.'}
                        </span>
                    </button>}
                </> : null}
            </ScreenStatusOverlay>

            <QuickAddModals quickAdd={quickAdd} memberId={current?.id} limits={limits} allowIR={currentLeague?.status !== 'offseason'} />
        </div>
    )
}

type PlayersSection = 'players' | 'saved' | 'compare' | 'waivers' | 'rankings' | 'news'
const SECTIONS: PlayersSection[] = ['players', 'saved', 'compare', 'waivers', 'rankings', 'news']

function initialSection(value: string | string[] | undefined): PlayersSection {
    return SECTIONS.find((section) => section === value) ?? 'players'
}

function PlayersScreen() {
    const focused = useIsFocused()
    const params = useLocalSearchParams()
    const { setParams } = useRouter()
    const { user, loading: authLoading } = useAuth()
    const { memberships, current, currentLeague, loading: leagueLoading, online, membershipValidated } = useLeagueContext()
    const owner = user && current && currentLeague ? JSON.stringify([sessionGeneration(), user.id, current.id, currentLeague.id]) : null
    const entry = useContext(TabEntryContext)
    const requested = params.section
    const resolveSection = (link?: string | string[]) => initialSection(link ?? readScreenSection(user?.id, current?.id, 'players'))
    const [route, setRoute] = useState(() => ({ owner, entry, requested, inherited: false, section: resolveSection(requested) }))
    const { section } = route
    const [opened, setOpened] = useState(() => new Set([section]))
    if (owner && (owner !== route.owner || entry !== route.entry || requested !== route.requested)) {
        // A membership switch can keep the very same history entry. Its link belongs to the previous member.
        const inherited = route.owner !== null && owner !== route.owner && entry === route.entry && requested === route.requested
        const next = resolveSection(inherited ? undefined : requested)
        setRoute({ owner, entry, requested, inherited, section: next })
        if (owner !== route.owner) setOpened(new Set([next]))
        else if (!opened.has(next)) setOpened(new Set(opened).add(next))
    }
    const savedPlayers = useSavedPlayers({
        accountId: user?.id,
        leagueId: currentLeague?.id,
        memberId: current?.id,
        enabled: membershipValidated && focused && !!user && !!current?.id && !!currentLeague?.id,
        online,
    })

    const clearingLink = route.inherited && [params.section, params.a, params.b, params.p, params.pa, params.pb].some(value => value !== undefined)
    useEffect(() => {
        if (!owner) return
        // Replace the old link too, or profile Back would treat it as a new deep link.
        if (clearingLink) setParams({ section: undefined, a: undefined, b: undefined, p: undefined, pa: undefined, pb: undefined })
        else if (requested) saveScreenSection(user?.id, current?.id, 'players', section)
    }, [owner, requested, clearingLink, section, user?.id, current?.id, setParams])

    const [lastDynasty, setLastDynasty] = useState<'rankings' | 'news'>('rankings')
    const openSection = useCallback((next: PlayersSection) => {
        if (next === 'rankings' || next === 'news') setLastDynasty(next)
        saveScreenSection(user?.id, current?.id, 'players', next)
        setRoute(prev => ({ ...prev, section: next }))
        setOpened((prev) => (prev.has(next) ? prev : new Set(prev).add(next)))
        setParams({ section: next })
    }, [user?.id, current?.id, setParams])

    if (authLoading || (leagueLoading && memberships.length === 0)) return <div className={styles.container} />
    if (!user || memberships.length === 0) return <NoLeagueState />

    return (
        <Page title="Players">
            <PageHeader
                tabs={(
                    <SegmentedControl<PlayersSection>
                        variant="tabs"
                        scrollable
                        value={section}
                        onChange={openSection}
                        options={[
                            { label: 'Players', value: 'players', 'aria-label': 'Show player search' },
                            {
                                label: 'Saved',
                                value: 'saved',
                                badge: savedPlayers.savedIds.size || undefined,
                                reserveBadge: true,
                                'aria-label': savedPlayers.savedIds.size > 0 ? `Show saved players, ${savedPlayers.savedIds.size}` : 'Show saved players',
                            },
                            { label: 'Compare', value: 'compare', 'aria-label': 'Compare players' },
                            { label: 'Waivers', value: 'waivers' },
                            { label: 'Rankings', value: 'rankings' },
                            { label: 'News', value: 'news' },
                        ]}
                        aria-label="Players sections"
                        idBase="players-section"
                        controlledPanelId="players-section-panel"
                    />
                )}
            />
            <div className={styles.panel} id="players-section-panel" role="tabpanel">
                {opened.has('players') ? (
                    <RetainedPanel active={focused && section === 'players'}>
                        <PlayerSearchSection mode="browse" savedPlayers={savedPlayers} />
                    </RetainedPanel>
                ) : null}
                {opened.has('saved') ? (
                    <RetainedPanel active={focused && section === 'saved'}>
                        <PlayerSearchSection mode="saved" savedPlayers={savedPlayers} onBrowsePlayers={() => openSection('players')} />
                    </RetainedPanel>
                ) : null}
                {opened.has('compare') ? (
                    <RetainedPanel active={focused && section === 'compare'}>
                        <PlayerCompareSection key={owner} ignoreLink={clearingLink} />
                    </RetainedPanel>
                ) : null}
                {opened.has('waivers') ? <RetainedPanel active={focused && section === 'waivers'}><WaiversSection active={focused && section === 'waivers'} onFindPlayer={() => openSection('players')} /></RetainedPanel> : null}

                {opened.has('rankings') || opened.has('news') ? (
                    <RetainedPanel active={focused && (section === 'rankings' || section === 'news')}>
                        <DynastyHub section={section === 'news' || (section !== 'rankings' && lastDynasty === 'news') ? 'news' : 'rankings'} />
                    </RetainedPanel>
                ) : null}
            </div>
        </Page>
    )
}

export default function PlayersScreenWithStatus() {
    return <ScreenStatusProvider><PlayersScreen /></ScreenStatusProvider>
}
