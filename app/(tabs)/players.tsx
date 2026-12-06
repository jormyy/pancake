import { STATS_WINDOW_OPTIONS, statsWindowDays, statsWindowLabel } from '@/lib/stats-window'
import { readScreenSection, saveScreenSection } from '@/lib/screen-section'
import { ListHeader } from '@/components/ui/ListHeader'
import { useScrollRestoration } from '@/lib/scroll-restoration'
import { ScreenStatusOverlay, ScreenStatusProvider, useScreenStatusScroll } from '@/components/ui/ScreenStatusOverlay'
import { useIsFocused } from '@react-navigation/native'
import {
    View,
    Text,
    TextInput,
    Pressable,
    ScrollView,
    StyleSheet,
    useWindowDimensions,
} from 'react-native'
import { FlashList } from '@shopify/flash-list'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { type OwnedEntry } from '@/lib/roster'
import { useLeagueContext } from '@/contexts/league-context'
import { colors, controlSize, fontWeight, radii, spacing, textStyles, typeScale } from '@/constants/tokens'
import { EmptyState } from '@/components/EmptyState'
import { playerDetailRoute } from '@/components/player/navigation'
import { PlayerSearchItem } from '@/components/PlayerSearchItem'
import { NoLeagueState } from '@/components/NoLeagueState'
import { Card, FilterSelect, LoadingState, MultiSelect, Page, PageHeader, SegmentedControl, usePageMetrics } from '@/components/ui'
import { Badge } from '@/components/ui/Badge'
import { SectionBand } from '@/components/ui/SectionBand'
import { Sheet } from '@/components/ui/Sheet'
import { RetainedPanel } from '@/components/ui/RetainedPanel'
import { playerListStyles as styles } from '@/components/ui/playerListStyles'
import { NBA_TEAM_OPTIONS } from '@/constants/nba'

import { usePlayerSearch, useVisiblePlayerRows, SORT_OPTIONS } from '@/hooks/use-player-search'
import { useSavedPlayers, type SavedPlayersState } from '@/hooks/use-saved-players'
import { useAuth } from '@/hooks/use-auth'
import { STAT_COLUMN_SORT, defaultPlayerSortDir, playerSortDirLabel, type PlayerSearchSortMode } from '@/lib/player-search-sort'
import {
    PLAYER_AVAILABILITY_FILTERS,
    PLAYER_CLASS_FILTERS,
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
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { readsAllowed } from '@/lib/lifecycle'

const WaiversSection = lazy(() => import('@/components/waivers/WaiversSection').then(m => ({ default: m.WaiversSection })))
const DynastyHub = lazy(() => import('@/components/dynasty/DynastyHub').then(m => ({ default: m.DynastyHub })))

const SEASON_YEAR = currentSeasonYear()
const SEASON_FILTERS = playerSeasonFilterOptions(SEASON_YEAR)
const TABLE_COLUMNS = ['FP', 'MIN', 'PTS', 'REB', 'AST', 'STL', 'BLK', '3PM', 'TO', 'GP']
const STAT_LABELS: Record<string, string> = {
    FP: 'Fantasy points', PTS: 'Points', REB: 'Rebounds', AST: 'Assists', STL: 'Steals',
    BLK: 'Blocks', '3PM': 'Three-pointers made', TO: 'Turnovers', GP: 'Games played', MIN: 'Minutes',
}

const EMPTY_OWNED_MAP = new Map<string, OwnedEntry>()
const EMPTY_WAIVER_IDS = new Set<string>()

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
        <ListHeader interactive style={[styles.tableHeader, { paddingRight: spacing.sm }]}>
            <View style={styles.tableHeaderCardRow}>
                <View style={styles.tableHeaderHeadshotSpacer} />
                <Text style={styles.tableHeaderPlayer}>Player</Text>
                <View style={styles.tableHeaderStatsGroup}>
                    {TABLE_COLUMNS.map((column) => {
                        const mode = STAT_COLUMN_SORT[column]
                        const active = mode != null && activeSort === mode
                        const disabled = mode == null || !onColumnSort
                        return (
                            <Pressable
                                key={column}
                                style={styles.tableHeaderStatBtn}
                                onPress={() => mode && onColumnSort?.(mode)}
                                disabled={disabled}
                                accessibilityRole="button"
                                accessibilityState={{ selected: active, disabled }}
                                accessibilityLabel={mode
                                    ? `Sort by ${STAT_LABELS[column] ?? column}${active && sortDir ? (sortDir === 'asc' ? ', ascending' : ', descending') : ''}`
                                    : STAT_LABELS[column] ?? column}
                            >
                                <Text style={[styles.tableHeaderStat, active && styles.tableHeaderStatActive]} numberOfLines={1}>
                                    {column}{active && sortDir ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                                </Text>
                            </Pressable>
                        )
                    })}
                </View>
            </View>
            <View style={styles.tableHeaderSaveSpacer} />
            <View style={styles.tableHeaderAddSpacer} />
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
        initialLiveStats: true,
        scoringSettings: currentLeague?.scoring_settings,
        ...(isSavedMode ? { includePlayerIds: savedPlayers.savedIdList, defaultAvailability: 'all' as const } : {}),
    })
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
    const scrollRestoration = useScrollRestoration(JSON.stringify([mode, 'players', user?.id, current?.id, leagueId, search.search.query, search.season.value, search.statsWindow.days, search.sort.mode, search.sort.dir, search.availabilityFilter.value, search.position.value, search.teamPicker.selectedTeams, search.playing.value, search.health.value, search.toggles]), search.results.listRef)
    const liveRows = useVisiblePlayerRows(search.results.players, leagueId, search.season.value,
        currentLeague?.scoring_settings, {
            enabled: focused && online && membershipValidated && !filtersOpen,
            ownerKey: JSON.stringify([user?.id, current?.id, leagueId]),
            initialTotals: search.results.totalsSnapshot,
        })
    const visibleRows = useMemo(
        () => (isSavedMode ? liveRows.rows.filter((player) => savedPlayers.savedIds.has(player.id)) : liveRows.rows),
        [isSavedMode, liveRows.rows, savedPlayers.savedIds],
    )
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
    const addBlockedReason = quickAdd.addBlockedReason
    const { handleAdd: quickAddHandleAdd, handleClaim: quickAddHandleClaim } = quickAdd
    const handleAddPlayer = useCallback((player: PlayerRow) => {
        if (availabilityUpdating && online) return
        if (playerSupportForLeague?.pendingClaimIds.has(player.id)) push('/players?section=waivers')
        else if (waiverIds.has(player.id)) void quickAddHandleClaim(player)
        else void quickAddHandleAdd(player)
    }, [online, availabilityUpdating, waiverIds, playerSupportForLeague?.pendingClaimIds, push, quickAddHandleClaim, quickAddHandleAdd])
    const handleOpenPlayer = useCallback((player: PlayerRow) => {
        push(playerDetailRoute(player, !ownedMap.has(player.id)))
    }, [push, ownedMap])
    const handlePreparePlayer = useCallback(() => {
        if (readsAllowed()) void import('@/app/player/[id]').catch(() => undefined)
    }, [])
    const toggleSave = savedPlayers.toggleSave
    const handleToggleSave = useCallback((player: PlayerRow) => {
        void toggleSave(player.id)
    }, [toggleSave])
    const renderPlayerItem = useCallback(({ item }: { item: PlayerRow }) => (
        <PlayerSearchItem
            item={item}
            currentMemberId={current?.id}
            ownedMap={ownedMap}
            waiverIds={waiverIds}
            waiverClearsAt={playerSupportForLeague?.waiverClearsAt.get(item.id) ?? null}
            claimPending={playerSupportForLeague?.pendingClaimIds.has(item.id) ?? false}
            isAdding={quickAdd.adding === item.id}
            addDisabled={online && availabilityUpdating}
            saved={savedPlayers.savedIds.has(item.id)}
            saveDisabled={savedPlayers.pendingIds.has(item.id)}
            onToggleSave={handleToggleSave}
            statMode={search.statsWindow.days === null ? 'season' : 'window'}
            showStats={showStatTable}
            showCompactStats={false}
            animate={false}
            addBlockedReason={addBlockedReason}
            onAdd={handleAddPlayer}
            onPress={handleOpenPlayer}
            onPrepare={handlePreparePlayer}
        />
    ), [search.statsWindow.days, current?.id, online, availabilityUpdating, ownedMap, waiverIds, playerSupportForLeague?.waiverClearsAt, playerSupportForLeague?.pendingClaimIds, quickAdd.adding, savedPlayers.savedIds, savedPlayers.pendingIds, handleToggleSave, showStatTable, addBlockedReason, handleAddPlayer, handleOpenPlayer, handlePreparePlayer])
    const playerListExtraData = [
        search.sort.mode,
        search.sort.dir,
        search.availabilityFilter.value,
        search.playing.value,
        search.health.value,
        search.teamPicker.selectedTeams.join(','),
        search.season.value ?? '',
        search.statsWindow.days ?? '',
        savedPlayers.savedIdList.join(','),
        Array.from(savedPlayers.pendingIds).join(','),
    ].join('|')
    const showInitialShell = authLoading || (leagueLoading && memberships.length === 0)
    const hasNoSavedPlayers = isSavedMode && savedPlayers.savedIdList.length === 0
    const resultCount = hasNoSavedPlayers ? 0 : visibleRows.length
    const resultCountLabel = resultCount === 0 && !hasNoSavedPlayers && (search.results.loading || search.results.isSnapshot)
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
    const summaryLoading = hasNoSavedPlayers
        ? savedPlayers.loading
        : !playerSupportReady || (visibleRows.length === 0 && search.results.loading)
    const addsLine = transactionState && transactionState.weeklyAddCount != null
        ? `${transactionState.weeklyAddCount}/${transactionState.weeklyAddLimit ?? '∞'} adds`
        : ''
    const summaryLine = [resultCountLabel, addsLine, waiverLine].filter(Boolean).join(' · ')
    const availabilityOptions = isSavedMode ? PLAYER_SAVED_AVAILABILITY_FILTERS : PLAYER_AVAILABILITY_FILTERS
    const listLabel = isSavedMode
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
            <FilterSelect
                variant={variant}
                label="Sort"
                value={search.sort.mode}
                options={SORT_OPTIONS}
                onChange={(value) => {
                    search.sort.setMode(value)
                    search.sort.setDir(defaultPlayerSortDir(value))
                }}
            />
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
    const listError = search.results.error ?? playerSupportError
    const listIsInitialLoading = !listError && (playerSupportLoading || availabilityUpdating || !playerSupportReady
        || search.results.loading || search.results.refreshing || search.results.isSnapshot)

    if (showInitialShell) {
        return <View style={styles.container} />
    }
    if (!user) return <NoLeagueState />
    if (memberships.length === 0 || !current || !leagueId) return <NoLeagueState />

    return (
        <View style={styles.container}>
          <View style={styles.contentWrap}>
            <View style={[localStyles.toolbar, { paddingHorizontal: padX }]}>
                <View style={localStyles.summaryRow} aria-busy={summaryLoading} accessibilityState={{ busy: summaryLoading }}>
                    <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} style={localStyles.summaryText}>{summaryLine}</Text>
                    {addBlockedReason ? (
                        <View testID="add-limit-notice" role="status" accessibilityLiveRegion="polite">
                            <Badge size="status" variant="soft" color={colors.dangerLight} textColor={colors.dangerDark} label="Add limit reached" accessibilityLabel={addBlockedReason} />
                        </View>
                    ) : null}
                </View>
                <View style={localStyles.toolbarRow}>
                    <TextInput
                        style={styles.searchInput}
                        placeholder={isSavedMode ? 'Search saved players...' : 'Search players...'}
                        placeholderTextColor={colors.inputPlaceholder}
                        value={search.search.query}
                        onChangeText={search.search.setQuery}
                        autoCorrect={false}
                        clearButtonMode="while-editing"
                        accessibilityLabel={isSavedMode ? 'Search saved players' : 'Search players'}
                    />
                    <Pressable
                        style={[localStyles.filterButton, search.activeFilterCount > 0 && localStyles.filterButtonActive]}
                        onPress={() => setFiltersOpen(true)}
                        accessibilityRole="button"
                        accessibilityLabel="Show filters"
                    >
                        <Text style={[localStyles.filterButtonText, search.activeFilterCount > 0 && localStyles.filterButtonTextActive]}>Filters</Text>
                        {search.activeFilterCount > 0 ? (
                            <View style={styles.filterCountDot}>
                                <Text style={styles.filterCountDotText}>{search.activeFilterCount}</Text>
                            </View>
                        ) : null}
                    </Pressable>
                    {search.activeFilterCount > 0 ? (
                        <Pressable onPress={search.clearAllFilters} style={localStyles.clearButton} accessibilityRole="button" accessibilityLabel="Clear all filters">
                            <Text style={localStyles.clearButtonText}>Clear</Text>
                        </Pressable>
                    ) : null}
                </View>
                <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={localStyles.quickFilterScroll}
                    contentContainerStyle={localStyles.quickFilterRow}
                >
                    {(['all', 'PG', 'SG', 'SF', 'PF', 'C'] as const).map((pos) => {
                        const active = search.position.value === pos
                        return (
                            <Pressable
                                key={pos}
                                onPress={() => search.position.setValue(pos)}
                                accessibilityRole="button"
                                accessibilityState={{ selected: active }}
                                style={[localStyles.quickChip, active && localStyles.quickChipActive]}
                            >
                                <Text style={[localStyles.quickChipText, active && localStyles.quickChipTextActive]}>
                                    {pos === 'all' ? 'All Pos' : pos}
                                </Text>
                            </Pressable>
                        )
                    })}
                    {!isSavedMode ? (
                        <Pressable
                            onPress={() => search.availabilityFilter.setValue(search.availabilityFilter.value === 'free_agents' ? 'all' : 'free_agents')}
                            accessibilityRole="button"
                            accessibilityState={{ selected: search.availabilityFilter.value === 'free_agents' }}
                            style={[localStyles.quickChip, search.availabilityFilter.value === 'free_agents' && localStyles.quickChipActive]}
                        >
                            <Text style={[localStyles.quickChipText, search.availabilityFilter.value === 'free_agents' && localStyles.quickChipTextActive]}>
                                Free agents
                            </Text>
                        </Pressable>
                    ) : null}
                </ScrollView>
                {savedPlayers.error && (!hasNoSavedPlayers || !isSavedMode) ? (
                    <Text accessibilityRole="alert" style={localStyles.saveError}>{savedPlayers.error}</Text>
                ) : null}
            </View>

            <Sheet visible={filtersOpen} title="Filters" onClose={() => setFiltersOpen(false)}>
                <View style={localStyles.sheetFields}>
                    {filterControls('field')}
                    <Pressable
                        style={[styles.sortDirButton, localStyles.sortDirInSheet]}
                        disabled={search.sort.mode === 'dynasty'}
                        onPress={() => search.sort.setDir((dir) => dir === 'asc' ? 'desc' : 'asc')}
                        accessibilityRole="button"
                    >
                        <Text style={styles.sortDirText}>{playerSortDirLabel(search.sort.mode, search.sort.dir)}</Text>
                    </Pressable>
                </View>
                <View style={localStyles.sheetActions}>
                    {search.activeFilterCount > 0 ? (
                        <Pressable onPress={search.clearAllFilters} style={localStyles.sheetClear} accessibilityRole="button" accessibilityLabel="Clear all filters">
                            <Text style={localStyles.clearButtonText}>Clear all</Text>
                        </Pressable>
                    ) : null}
                    <Pressable onPress={() => setFiltersOpen(false)} style={localStyles.sheetDone} accessibilityRole="button">
                        <Text style={localStyles.sheetDoneText} numberOfLines={1}>{`Show ${resultCountLabel}`}</Text>
                    </Pressable>
                </View>
            </Sheet>

            <View style={[localStyles.results, { paddingHorizontal: padX }]} aria-busy={listIsInitialLoading || search.results.loadingMore} accessibilityState={{ busy: listIsInitialLoading || search.results.loadingMore }}>
                <Card padding="none" elevated="none" style={localStyles.listCard}>
                    <SectionBand label={listLabel} detail={<Text style={localStyles.bandDetail} numberOfLines={1}>{averageLabel}</Text>} />
                    <FlashList
                        {...scrollRestoration}
                        style={localStyles.list}
                        onScroll={event => { statusScroll.onScroll?.(event); scrollRestoration.onScroll(event) }}
                        scrollEventThrottle={16}
                        ref={search.results.listRef}
                        data={hasNoSavedPlayers ? [] : visibleRows}
                        onViewableItemsChanged={liveRows.onViewableItemsChanged}
                        extraData={playerListExtraData}
                        keyExtractor={(p: PlayerRow) => p.id}
                        contentContainerStyle={statusScroll.contentStyle((hasNoSavedPlayers || visibleRows.length === 0) && !listIsInitialLoading ? styles.emptyContainer : undefined)}
                        ListHeaderComponent={showStatTable ? (
                            <PlayerTableHeader activeSort={search.sort.mode} sortDir={search.sort.dir} onColumnSort={handleColumnSort} />
                        ) : null}
                        renderItem={renderPlayerItem}
                        ListEmptyComponent={
                            hasNoSavedPlayers
                                ? savedPlayers.loading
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
                        onEndReached={hasNoSavedPlayers ? undefined : search.results.loadMore}
                        onEndReachedThreshold={0.3}
                        ListFooterComponent={
                            <View style={localStyles.pageProgress}>
                                <Text style={localStyles.freshnessText} accessibilityLiveRegion="polite">{!hasNoSavedPlayers && search.results.loadingMore ? 'Loading more players…' : ''}</Text>
                            </View>
                        }
                    />
                </Card>
            </View>
          </View>
            <ScreenStatusOverlay>
                {search.results.players.length > 0 && (!online || search.results.error || playerSupportError) && <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Refresh player data"
                    disabled={!online || search.results.refreshing}
                    onPress={() => { void refreshPlayers() }}
                    style={localStyles.freshness}
                >
                    <Text style={localStyles.freshnessText} accessibilityLiveRegion="polite">
                        {!online ? 'Offline. Saved player results may be out of date.'
                            : 'Player refresh failed. Saved results may be out of date. Tap to retry.'}
                    </Text>
                </Pressable>}
            </ScreenStatusOverlay>

            <QuickAddModals quickAdd={quickAdd} memberId={current?.id} limits={limits} />
        </View>
    )
}

type PlayersSection = 'players' | 'saved' | 'waivers' | 'rankings' | 'news'
const SECTIONS: PlayersSection[] = ['players', 'saved', 'waivers', 'rankings', 'news']

function initialSection(value: string | string[] | undefined): PlayersSection {
    return SECTIONS.find((section) => section === value) ?? 'players'
}

function PlayersScreen() {
    const focused = useIsFocused()
    const params = useLocalSearchParams<{ section?: string }>()
    const { setParams } = useRouter()
    const { user, loading: authLoading } = useAuth()
    const { memberships, current, currentLeague, loading: leagueLoading, online, membershipValidated } = useLeagueContext()
    const [section, setSection] = useState<PlayersSection>(() => initialSection(params.section ?? readScreenSection(user?.id, current?.id, 'players')))
    const [opened, setOpened] = useState<Set<PlayersSection>>(() => new Set([initialSection(params.section ?? readScreenSection(user?.id, current?.id, 'players'))]))
    const savedPlayers = useSavedPlayers({
        accountId: user?.id,
        leagueId: currentLeague?.id,
        memberId: current?.id,
        enabled: membershipValidated && focused && !!user && !!current?.id && !!currentLeague?.id,
        online,
    })

    useEffect(() => {
        const saved = params.section ?? readScreenSection(user?.id, current?.id, 'players')
        if (!saved) return
        const next = initialSection(saved)
        saveScreenSection(user?.id, current?.id, 'players', next)
        setSection(next)
        setOpened((prev) => (prev.has(next) ? prev : new Set(prev).add(next)))
    }, [params.section, user?.id, current?.id])

    const [lastDynasty, setLastDynasty] = useState<'rankings' | 'news'>('rankings')
    const openSection = useCallback((next: PlayersSection) => {
        if (next === 'rankings' || next === 'news') setLastDynasty(next)
        saveScreenSection(user?.id, current?.id, 'players', next)
        setSection(next)
        setOpened((prev) => (prev.has(next) ? prev : new Set(prev).add(next)))
        setParams({ section: next })
    }, [user?.id, current?.id, setParams])

    if (authLoading || (leagueLoading && memberships.length === 0)) return <View style={styles.container} />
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
                            { label: 'Players', value: 'players', accessibilityLabel: 'Show player search' },
                            {
                                label: 'Saved',
                                value: 'saved',
                                badge: savedPlayers.savedIds.size || undefined,
                                accessibilityLabel: savedPlayers.savedIds.size > 0 ? `Show saved players, ${savedPlayers.savedIds.size}` : 'Show saved players',
                            },
                            { label: 'Waivers', value: 'waivers' },
                            { label: 'Rankings', value: 'rankings' },
                            { label: 'News', value: 'news' },
                        ]}
                        accessibilityLabel="Players sections"
                        idBase="players-section"
                        controlledPanelId="players-section-panel"
                    />
                )}
            />
            <View style={localStyles.panel} nativeID="players-section-panel" role="tabpanel">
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
                {opened.has('waivers') ? <RetainedPanel active={focused && section === 'waivers'}><Suspense fallback={<LoadingState />}><WaiversSection active={focused && section === 'waivers'} onFindPlayer={() => openSection('players')} /></Suspense></RetainedPanel> : null}

                {opened.has('rankings') || opened.has('news') ? (
                    <RetainedPanel active={focused && (section === 'rankings' || section === 'news')}>
                        <Suspense fallback={<LoadingState />}><DynastyHub section={section === 'news' || (section !== 'rankings' && lastDynasty === 'news') ? 'news' : 'rankings'} /></Suspense>
                    </RetainedPanel>
                ) : null}
            </View>
        </Page>
    )
}

const localStyles = StyleSheet.create({
    freshness: { minHeight: controlSize.minTouch, justifyContent: 'center', paddingVertical: spacing.sm },
    freshnessText: { ...typeScale.small, color: colors.textSecondary },
    panel: { flex: 1, minHeight: 0 },
    results: { flex: 1, minHeight: 320, paddingTop: spacing.md },
    listCard: { flex: 1, minHeight: 0, overflow: 'hidden' },
    list: { flex: 1, minHeight: 0 },
    bandDetail: { ...typeScale.caption, color: colors.textMuted },
    pageProgress: { minHeight: controlSize.minTouch, alignItems: 'center', justifyContent: 'center' },
    toolbar: { gap: spacing.xs, paddingTop: spacing.none },
    summaryRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm, minHeight: textStyles.meta.lineHeight },
    summaryText: { ...textStyles.meta, color: colors.textSecondary, fontWeight: fontWeight.semibold, fontVariant: ['tabular-nums'] as const, flexShrink: 1 },
    toolbarRow: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: spacing.sm,
    },
    quickFilterScroll: { flexGrow: 0, flexShrink: 0 },
    quickFilterRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.xs,
        paddingTop: spacing.xs,
    },
    quickChip: {
        minHeight: controlSize.button.sm.height,
        paddingHorizontal: spacing.md,
        borderRadius: radii.full,
        borderWidth: 1,
        borderColor: colors.borderLight,
        backgroundColor: colors.bgCard,
        alignItems: 'center',
        justifyContent: 'center',
    },
    quickChipActive: {
        borderColor: colors.primary,
        backgroundColor: colors.primaryLight,
    },
    quickChipText: {
        ...typeScale.caption,
        fontWeight: fontWeight.semibold,
        color: colors.textSecondary,
    },
    quickChipTextActive: {
        color: colors.primaryDark,
        fontWeight: fontWeight.bold,
    },
    filterButton: {
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        minHeight: controlSize.minTouch,
        paddingHorizontal: spacing.lg,
        borderRadius: radii.lg,
        borderCurve: 'continuous',
        borderWidth: 1,
        borderColor: colors.borderLight,
        backgroundColor: colors.bgCard,
    },
    filterButtonActive: { backgroundColor: colors.primaryLight, borderColor: colors.primaryBorder },
    filterButtonText: { ...typeScale.small, fontWeight: fontWeight.bold, color: colors.textSecondary },
    filterButtonTextActive: { color: colors.primaryDark },
    clearButton: { flexShrink: 0, minHeight: controlSize.minTouch, justifyContent: 'center', paddingHorizontal: spacing.md },
    clearButtonText: { ...typeScale.small, fontWeight: fontWeight.bold, color: colors.dangerDark },
    sheetFields: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg },
    sheetActions: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.xl },
    sortDirInSheet: { flexGrow: 1, flexBasis: 140, minHeight: controlSize.minTouch },
    sheetClear: {
        flexShrink: 0,
        minHeight: controlSize.minTouch,
        justifyContent: 'center',
        paddingHorizontal: spacing.xl,
        borderRadius: radii.md,
        borderWidth: 1,
        borderColor: colors.borderLight,
    },
    sheetDone: {
        flex: 1,
        minHeight: controlSize.minTouch,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: radii.md,
        backgroundColor: colors.primary,
    },
    sheetDoneText: { ...typeScale.row, fontWeight: fontWeight.bold, color: colors.textWhite },
    saveError: { ...typeScale.small, color: colors.dangerDark },
})

export { ScreenErrorFallback as ErrorBoundary } from '@/components/ScreenErrorFallback'

export default function PlayersScreenWithStatus() {
    return <ScreenStatusProvider><PlayersScreen /></ScreenStatusProvider>
}
