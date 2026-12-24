import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { formatLeagueDate } from '@/lib/timezone'
import { NewsRow } from './NewsRow'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { newsFeedReady, updateNewsCache, type DynastyNewsCache, type NewsFeed } from '@/components/dynasty/news-cache'
import { DeferredContent } from '@/components/ui/DeferredContent'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { FlashList } from '@shopify/flash-list'
import type { FlashListRef } from '@shopify/flash-list'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useScrollRestoration } from '@/lib/scroll-restoration'
import { useRememberedState } from '@/lib/view-memory'
import {
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    View,
} from 'react-native'
import { useRouter } from '@/lib/navigation'

import { EmptyState } from '@/components/EmptyState'
import { ItemSeparator } from '@/components/ItemSeparator'
import { Button, Card, ErrorBanner, FilterSelect, Input, SegmentedControl } from '@/components/ui'
import { SectionBand } from '@/components/ui/SectionBand'
import { usePageMetrics } from '@/components/ui/Page'
import { RetainedPanel } from '@/components/ui/RetainedPanel'
import { useLeagueContext } from '@/contexts/league-context'
import { useDynastyRankings, type DynastyRankingView } from '@/hooks/use-dynasty-rankings'
import { useAuth } from '@/hooks/use-auth'
import { useFocusAsyncData } from '@/hooks/use-focus-async-data'
import { getDynastyNews, getMyDynastyNews, getMyDynastyNewsPlayerIds, type DynastyNewsItem, type DynastyRankPlayer } from '@/lib/dynasty'
import { formatAvgPoints, playerHeadshotUrl } from '@/lib/format'
import { getEligiblePositions } from '@/lib/players'
import { API_URL } from '@/lib/shared/api'
import { getLeagueMembers } from '@/lib/league'
import { colors, fontWeight, controlSize, layout, radii, spacing, table, textStyles, typeScale } from '@/constants/tokens'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'

type DynastySection = 'rankings' | 'news'
const EMPTY_NEWS: DynastyNewsItem[] = []
const ALL_TEAMS = 'all'
const DYNASTY_NEWS_CACHE_PREFIX = 'pancake:dynasty-news:v1:'

const dynastyNewsCacheKey = (userId?: string, memberId?: string, leagueId?: string) =>
    `${DYNASTY_NEWS_CACHE_PREFIX}${userId ?? 'anon'}:${leagueId ?? 'none'}:${memberId ?? 'none'}`
function isPlaceholderHeadshot(uri: string | null): boolean {
    return uri?.endsWith('/0.png') ?? false
}

function proxiedNbaHeadshotUrl(nbaId: string | null): string | null {
    if (!nbaId) return null
    return `${API_URL}/players/headshot/${nbaId}`
}

function playerAvatarUri(player: DynastyRankPlayer): string | null {
    if (player.headshotUrl && !isPlaceholderHeadshot(player.headshotUrl)) return player.headshotUrl
    return proxiedNbaHeadshotUrl(player.nbaId) ?? playerHeadshotUrl(player.nbaId) ?? player.headshotUrl
}

function formatDate(value: string | null, timezone?: string): string {
    if (!value) return 'Not synced'
    const timestamp = Date.parse(value)
    if (!Number.isFinite(timestamp) || timestamp <= 0) return 'Not synced'
    return formatLeagueDate(timestamp, timezone).replace(' ', '\u00a0')
}

function playerPositions(player: DynastyRankPlayer): string[] {
    if (player.sourcePositions?.length) return player.sourcePositions
    return getEligiblePositions({ eligible_positions: player.eligiblePositions, position: player.position })
}

function RankMovement({ value }: { value: number }) {
    const icon = value > 0 ? 'trending-up' : value < 0 ? 'trending-down' : 'trending-flat'
    const color = value > 0 ? colors.successDark : value < 0 ? colors.danger : colors.textMuted

    return (
        <View style={styles.rankMovement}>
            <MaterialIcons name={icon} size={controlSize.icon.sm} color={color} />
            {value !== 0 ? <Text style={[styles.rankMovementText, { color }]}>{Math.abs(value)}</Text> : null}
        </View>
    )
}

function RankingRowImpl({
    player,
    onPress,
}: {
    player: DynastyRankPlayer
    onPress: (player: DynastyRankPlayer) => void
}) {
    const positions = playerPositions(player)
    const canOpen = player.playerId != null
    const valueText = player.valueRange
        ? `${player.valueRange.low}–${player.valueRange.high}`
        : String(player.selectedValue ?? '—')
    const support = player.isDraftPick ? 'Future rookie pick' : [
        player.projectionPoints == null ? null : `${formatAvgPoints(player.projectionPoints)} projected FP/G`,
        player.confidence == null ? null : `${Math.round(player.confidence * 100)}% confidence`,
    ].filter(Boolean).join(' · ')

    return (
        <Pressable
            onPress={() => onPress(player)}
            disabled={!canOpen}
            style={styles.rankRow}
            accessibilityRole={canOpen ? 'button' : undefined}
            accessibilityLabel={canOpen ? `Open ${player.displayName}` : player.displayName}
        >
            <View style={styles.rankNumber}>
                <Text style={styles.rankNumberText} numberOfLines={1}>{player.dynastyRank}</Text>
                {player.rankChange !== 0 ? <RankMovement value={player.rankChange} /> : null}
            </View>
            {player.isDraftPick ? <>
                <View style={styles.draftBadge}><MaterialIcons name="style" size={controlSize.icon.md} color={colors.primaryDark} /></View>
                <View style={styles.rankMain}><Text style={styles.playerName} numberOfLines={1}>{player.displayName}</Text><Text style={styles.valueText} numberOfLines={1}>Value {valueText}</Text><Text style={styles.decisionMeta} numberOfLines={1}>{support}</Text></View>
            </> : <PlayerRowContent name={player.displayName} nbaId={player.nbaId} headshotUrl={playerAvatarUri(player)} team={player.sourceTeam ?? player.nbaTeam}
                positions={positions} age={player.age} yearsExp={player.yearsExp} careerGames={player.careerGames} injuryStatus={player.injuryStatus}
                stats={`Value ${valueText}${support ? ` · ${support}` : ''}`} />}

        </Pressable>
    )
}

const RankingRow = memo(RankingRowImpl)

export function DynastyHub({ section }: { section: DynastySection }) {
    const timezone = useLeagueTimezone()
    const router = useRouter()
    const { padX } = usePageMetrics()
    const { user } = useAuth()
    const { current, currentLeague } = useLeagueContext()
    const [feed, setFeed] = useState<NewsFeed>('news')
    const { data: decisionMembers, error: membersError } = useFocusAsyncData(
        () => currentLeague ? getLeagueMembers(currentLeague.id) : Promise.resolve([]),
        [currentLeague?.id],
        { staleMs: 5 * 60_000, enabled: section === 'rankings' },
    )
    const rankings = useDynastyRankings({
        enabled: section === 'rankings',
        userId: user?.id ?? '',
        memberId: current?.id ?? '',
        leagueId: currentLeague?.id ?? '',
        scoringSettings: currentLeague?.scoring_settings,
        teamCount: Math.max(4, decisionMembers?.length ?? 12),
    })
    const [teamId, setTeamId] = useRememberedState(JSON.stringify(['rankings', user?.id, current?.id, currentLeague?.id]), 'team', ALL_TEAMS)
    // An id picked in another league matches no member here, which reads as all teams.
    const team = decisionMembers?.find((member) => member.id === teamId)
    const teamName = team?.team_name ?? 'Unnamed team'
    const teamOptions = useMemo(() => [
        { key: ALL_TEAMS, label: 'All teams' },
        ...[...(decisionMembers ?? [])]
            .sort((left, right) => Number(right.id === current?.id) - Number(left.id === current?.id))
            .map((member) => {
                const name = member.team_name ?? 'Unnamed team'
                return { key: member.id, label: member.id === current?.id ? `${name} (you)` : name }
            }),
    ], [current?.id, decisionMembers])
    const { data: teamPlayerIds, error: teamError, refresh: refreshTeam } = useFocusAsyncData(
        () => team && currentLeague ? getMyDynastyNewsPlayerIds(team.id, currentLeague.id) : Promise.resolve([]),
        [team?.id, currentLeague?.id, user?.id],
        { staleMs: 5 * 60_000, enabled: section === 'rankings' && Boolean(team) },
    )
    // A remembered team is known before its roster is; showing everyone meanwhile would lose the scroll position.
    const teamLoading = team ? !teamPlayerIds && !teamError : teamId !== ALL_TEAMS && !decisionMembers && !membersError
    const shownPlayers = useMemo(() => {
        if (teamLoading) return []
        if (!team) return rankings.players
        const rostered = new Set(teamPlayerIds ?? [])
        return rankings.players.filter((player) => player.playerId != null && rostered.has(player.playerId))
    }, [rankings.players, team, teamLoading, teamPlayerIds])
    // A search narrows the list too, so the count is only the team's own gap without one.
    const unlistedCount = team && teamPlayerIds && !rankings.loading && !rankings.query.trim()
        ? teamPlayerIds.length - shownPlayers.length
        : 0
    const handleOpenRankedPlayer = useCallback((player: DynastyRankPlayer) => {
        if (player.playerId) router.push(`/player/${player.playerId}`)
    }, [router])
    const renderRankingRow = useCallback(({ item }: { item: DynastyRankPlayer }) => (
        <RankingRow
            player={item}
            onPress={handleOpenRankedPlayer}
        />
    ), [handleOpenRankedPlayer])
    const rankingListRef = useRef<FlashListRef<DynastyRankPlayer>>(null)
    const rankingView = rankings.view
    const shownRanking = useRef({ rankingView, teamId })
    useEffect(() => {
        // Only a new view or team starts at the top; mounting again must keep the restored position.
        if (shownRanking.current.rankingView === rankingView && shownRanking.current.teamId === teamId) return
        shownRanking.current = { rankingView, teamId }
        rankingListRef.current?.scrollToOffset({ offset: 0, animated: false })
    }, [rankingView, teamId])
    const rankingScroll = useScrollRestoration(JSON.stringify(['rankings', user?.id, current?.id, currentLeague?.id]), rankingListRef)
    const cachedNews = readPersistentCache<DynastyNewsCache>(dynastyNewsCacheKey(user?.id, current?.id, currentLeague?.id)) ?? undefined
    const { data: newsData, loading: newsLoading, error: newsError, refresh: refreshNews } = useFocusAsyncData(
        async () => {
            const previous = readPersistentCache<DynastyNewsCache>(dynastyNewsCacheKey(user?.id, current?.id, currentLeague?.id))
            const items = feed === 'news'
                ? await getDynastyNews(30)
                : current && currentLeague ? await getMyDynastyNews(current.id, currentLeague.id, 30) : EMPTY_NEWS
            return updateNewsCache(previous, feed, items)
        },
        [current?.id, currentLeague?.id, user?.id, feed],
        { staleMs: 5 * 60_000, initialData: newsFeedReady(cachedNews, feed) ? cachedNews : undefined, enabled: section === 'news',
            onLoaded: (result) => writePersistentCache(dynastyNewsCacheKey(user?.id, current?.id, currentLeague?.id), result),
        },
    )
    const news = newsData?.news ?? EMPTY_NEWS
    const myNews = newsData?.myNews ?? EMPTY_NEWS
    const activeNews = feed === 'my-news' ? myNews : news
    const { data: rosterPlayerIds } = useFocusAsyncData(
        () => current && currentLeague ? getMyDynastyNewsPlayerIds(current.id, currentLeague.id) : Promise.resolve([]),
        [current?.id, currentLeague?.id, user?.id],
        { staleMs: 5 * 60_000, enabled: section === 'news' },
    )
    const myNewsPlayerIds = useMemo(() => new Set(rosterPlayerIds ?? []), [rosterPlayerIds])
    const activeNewsHydrated = activeNews.length > 0 || (!newsLoading && !newsError && newsFeedReady(newsData, feed))
    const emptyNewsMessage = feed === 'my-news' ? 'No news for your players.' : 'No dynasty news yet.'
    const searchText = rankings.query.trim()
    const emptyRankings = rankings.loading || teamLoading || (team && teamError && !teamPlayerIds)
        ? null
        : searchText
            ? <EmptyState message={team ? `No players on ${teamName} match "${searchText}".` : `No ranked players match "${searchText}".`} actionLabel="Clear search" onAction={() => rankings.setQuery('')} fullScreen={false} />
            : <EmptyState message={team ? `No ${teamName} players in this view.` : 'No ranked players in this view.'} fullScreen={false} />
    const rankingFooter = (
        <View>
            {unlistedCount > 0 ? (
                <Text style={styles.unlistedText}>
                    {unlistedCount === 1 ? '1 rostered player is not in this view.' : `${unlistedCount} rostered players are not in this view.`}
                </Text>
            ) : null}
            {rankings.loadMoreError ? (
                <Pressable style={styles.footerRetry} onPress={() => void rankings.retryLoadMore()} accessibilityRole="button" accessibilityLabel="Retry rankings">
                    <MaterialIcons name="refresh" size={controlSize.icon.sm} color={colors.primaryDark} />
                    <Text style={styles.footerRetryText}>Retry rankings</Text>
                </Pressable>
            ) : null}

        </View>
    )

    return (
            <View style={[styles.contentWrap, { paddingHorizontal: padX }]}>
                <View style={styles.body}>
                <RetainedPanel active={section === 'rankings'}>
                    <View style={styles.body}>
                        <View style={styles.controlRow}>
                            <SegmentedControl<DynastyRankingView>
                                value={rankings.view}
                                onChange={rankings.setView}
                                options={[
                                    { label: '5-Year Points', value: 'five-year' },
                                    { label: '3-Year Points', value: 'three-year' },
                                    { label: 'Rookies & Picks', value: 'rookies-picks' },
                                ]}
                                accessibilityLabel="Dynasty ranking views"
                                idBase="dynasty-ranking-view"
                                scrollable
                            />
                        </View>
                        <View style={styles.searchRow}>
                            <Input
                                value={rankings.query}
                                onChangeText={rankings.setQuery}
                                placeholder="Search rankings"
                                leftIcon="search"
                                autoCorrect={false}
                                accessibilityLabel="Search dynasty rankings"
                                containerStyle={styles.searchField}
                            />
                            {decisionMembers?.length ? (
                                <View style={styles.teamFilter}>
                                    <FilterSelect
                                        label="League team"
                                        variant="chip"
                                        value={team ? team.id : ALL_TEAMS}
                                        options={teamOptions}
                                        onChange={setTeamId}
                                    />
                                </View>
                            ) : null}
                        </View>
                        {team && teamError ? <ErrorBanner message={`Could not load the ${teamName} roster. Tap to retry.`} onRetry={() => void refreshTeam()} /> : null}
                        {rankings.error && rankings.players.length > 0 ? <ErrorBanner message="Rankings could not refresh. Tap to retry." onRetry={() => void rankings.refresh()} /> : null}
                        <DeferredContent ready={!rankings.loading || rankings.players.length > 0 || Boolean(rankings.error)}>
                        {rankings.error && rankings.players.length === 0 ? (
                            <View style={styles.errorState}>
                                <MaterialIcons name="error-outline" size={26} color={colors.danger} />
                                <Text style={styles.errorTitle}>Rankings could not load</Text>
                                <Text style={styles.errorText}>{rankings.error.message}</Text>
                                <Button title="Retry" icon="refresh" accessibilityLabel="Retry rankings" onPress={() => void rankings.refresh()} />
                            </View>
                        ) : (
                            <Card padding="none" elevated="none" style={styles.rankingCard}>
                                <SectionBand label="Dynasty rankings" detail={<Text style={styles.bandDetail} numberOfLines={1}>{shownPlayers.length}</Text>} />
                                <FlashList
                                    {...rankingScroll}
                                    ref={rankingListRef}
                                    style={styles.list}
                                    data={shownPlayers}
                                    keyExtractor={(player) => player.rankingId}
                                    ItemSeparatorComponent={ItemSeparator}
                                    contentContainerStyle={shownPlayers.length === 0 && !rankings.loading ? styles.emptyContainer : undefined}
                                    renderItem={renderRankingRow}
                                    ListEmptyComponent={emptyRankings}
                                    ListFooterComponent={rankingFooter}
                                    onEndReached={rankings.loadMore}
                                    onEndReachedThreshold={0.4}
                                />
                            </Card>
                        )}
                        </DeferredContent>
                    </View>
                </RetainedPanel>
                <RetainedPanel active={section === 'news'}>
                    <ScrollView
                        contentContainerStyle={styles.newsContent}
                    >
                        <View style={styles.controlRow}>
                            <SegmentedControl<NewsFeed>
                                value={feed}
                                onChange={setFeed}
                                options={[
                                    { label: 'All news', value: 'news' },
                                    { label: 'My players', value: 'my-news', badge: myNews.length },
                                ]}
                                accessibilityLabel="News feed"
                                idBase="dynasty-news-feed"
                                scrollable
                            />
                        </View>
                        {newsError ? (
                            <ErrorBanner message="Failed to load news. Tap to retry." onRetry={() => void refreshNews()} />
                        ) : null}

                        <DeferredContent ready={activeNewsHydrated}>
                        {activeNewsHydrated ? (
                            <Card padding="none" elevated="none" style={styles.listCard}>
                                <SectionBand label={feed === 'my-news' ? 'My players' : 'All dynasty news'} detail={<Text style={styles.bandDetail} numberOfLines={1}>{activeNews.length}</Text>} />
                                <View style={styles.newsList}>
                                    {activeNews.length === 0 ? (
                                        <EmptyState message={emptyNewsMessage} fullScreen={false} />
                                    ) : (
                                        activeNews.map((item, index) => (
                                            <View key={item.id}>
                                                <NewsRow item={item} dateLabel={formatDate(item.publishedAt, timezone)}
                                                    onYourTeam={feed === 'news' && item.playerId != null && myNewsPlayerIds.has(item.playerId)} />
                                                {index < activeNews.length - 1 ? <View style={styles.separator} /> : null}
                                            </View>
                                        ))
                                    )}
                                </View>
                            </Card>
                        ) : null}
                        </DeferredContent>
                    </ScrollView>
                </RetainedPanel>
                </View>
            </View>
    )
}

const styles = StyleSheet.create({
    contentWrap: {
        flex: 1,
        width: '100%',
        maxWidth: layout.contentMaxWidth,
        alignSelf: 'center',
        paddingTop: spacing.md,
    },
    body: { flex: 1, gap: spacing.md },

    controlRow: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.lg,
    },
    searchField: { flex: 1, maxWidth: 420 },
    teamFilter: { flexShrink: 0, maxWidth: '45%' },
    unlistedText: { ...textStyles.meta, padding: spacing.md, textAlign: 'center' },
    searchRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.lg,
    },
    rankRow: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: spacing.md,
        paddingHorizontal: spacing.sm,
        gap: spacing.md,
    },
    rankNumber: {
        minWidth: table.statColWidth,
        flexShrink: 0,
        alignItems: 'center',
        gap: spacing.xxs,
    },
    rankNumberText: { ...textStyles.rowTitle, color: colors.primaryDark, fontVariant: ['tabular-nums'] },
    rankMovement: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: spacing.xxs,
    },
    rankMovementText: { ...textStyles.meta, ...typeScale.caption },
    rankMain: { flex: 1, minWidth: 0, gap: spacing.xxs },
    playerName: { ...textStyles.rowTitle, flex: 1, minWidth: 0 },
    valueText: { ...textStyles.stat, fontWeight: fontWeight.bold, color: colors.primaryDark },
    draftBadge: {
        flexShrink: 0,
        width: table.headerHeight,
        height: table.headerHeight,
        borderRadius: radii.full,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: colors.primaryLight,
    },
    decisionMeta: { ...textStyles.meta },
    newsContent: { paddingBottom: spacing.md, gap: spacing.md, width: '100%', maxWidth: layout.formMaxWidth, alignSelf: 'center' },
    listCard: { overflow: 'hidden' },
    rankingCard: { flex: 1, minHeight: 0, overflow: 'hidden' },
    list: { flex: 1, minHeight: 0 },
    newsList: { padding: spacing.md },
    bandDetail: { ...typeScale.caption, color: colors.textMuted },
    separator: { height: 1, backgroundColor: colors.borderLight },
    emptyContainer: { flexGrow: 1, justifyContent: 'center' },
    errorState: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        gap: spacing.md,
        padding: spacing['3xl'],
    },
    errorTitle: {
        ...typeScale.title,
        fontWeight: fontWeight.extrabold,
        color: colors.textPrimary,
    },
    errorText: {
        ...typeScale.small,
        maxWidth: 520,
        textAlign: 'center',
        color: colors.textMuted,
    },
    footerRetry: {
        minHeight: 54,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: spacing.sm,
    },
    footerRetryText: { ...typeScale.small, fontWeight: fontWeight.bold, color: colors.primaryDark },
})
