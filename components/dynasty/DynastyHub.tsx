import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { formatLeagueDate } from '@/lib/timezone'
import { NewsRow } from './NewsRow'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { newsFeedReady, updateNewsCache, type DynastyNewsCache, type NewsFeed } from '@/components/dynasty/news-cache'
import { DeferredContent } from '@/components/ui/DeferredContent'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { VirtualList, type VirtualListRef } from '@/components/ui/VirtualList'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useScrollRestoration } from '@/lib/scroll-restoration'
import { useRememberedState } from '@/lib/view-memory'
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
import { colors, controlSize, layout } from '@/constants/tokens'
import { ScrollArea } from '@/components/ui/ScrollArea'
import styles from './DynastyHub.module.css'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'

type DynastySection = 'rankings' | 'news'
const SEARCH_FIELD = { flex: 1, maxWidth: layout.dynasty.searchMaxWidth }
const RANKING_CARD = { flex: 1, minHeight: 0, overflow: 'hidden' as const }
const LIST_CARD = { overflow: 'hidden' as const }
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
        <div className={styles.rankMovement}>
            <MaterialIcons name={icon} size={controlSize.icon.sm} color={color} />
            {value !== 0 ? <span className={styles.rankMovementText} style={{ color }}>{Math.abs(value)}</span> : null}
        </div>
    )
}

function RankingRowImpl({
    player,
    onClick,
}: {
    player: DynastyRankPlayer
    onClick: (player: DynastyRankPlayer) => void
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
        <button
            type="button"
            onClick={() => onClick(player)}
            disabled={!canOpen}
            className={styles.rankRow}
            aria-label={canOpen ? `Open ${player.displayName}` : player.displayName}
        >
            <div className={styles.rankNumber}>
                <span className={styles.rankNumberText}>{player.dynastyRank}</span>
                {player.rankChange !== 0 ? <RankMovement value={player.rankChange} /> : null}
            </div>
            {player.isDraftPick ? <>
                <div className={styles.draftBadge}><MaterialIcons name="style" size={controlSize.icon.md} color={colors.primaryDark} /></div>
                <div className={styles.rankMain}><span className={styles.playerName}>{player.displayName}</span><span className={styles.valueText}>Value {valueText}</span><span className={styles.decisionMeta}>{support}</span></div>
            </> : <PlayerRowContent name={player.displayName} nbaId={player.nbaId} headshotUrl={playerAvatarUri(player)} team={player.sourceTeam ?? player.nbaTeam}
                positions={positions} age={player.age} yearsExp={player.yearsExp} careerGames={player.careerGames} injuryStatus={player.injuryStatus}
                stats={`Value ${valueText}${support ? ` · ${support}` : ''}`} />}

        </button>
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
    const { data: decisionMembers, error: membersError, refreshIfStale: retryMembers } = useFocusAsyncData(
        () => currentLeague ? getLeagueMembers(currentLeague.id) : Promise.resolve([]),
        [currentLeague?.id, current?.id, user?.id],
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
    const { data: teamPlayerIds, error: teamError, refreshIfStale: retryTeam } = useFocusAsyncData(
        () => team && currentLeague ? getMyDynastyNewsPlayerIds(team.id, currentLeague.id) : Promise.resolve([]),
        [team?.id, currentLeague?.id, current?.id, user?.id],
        { staleMs: 5 * 60_000, enabled: section === 'rankings' && Boolean(team) },
    )
    const rankingsLoadError = rankings.players.length === 0 ? rankings.error : null
    const retryRankings = () => {
        if (rankings.error) void rankings.refresh()
        void retryMembers()
        if (team) void retryTeam()
    }
    // A remembered team is known before its roster is; showing everyone meanwhile would lose the scroll position.
    const teamLoading = team ? !teamPlayerIds && !teamError : teamId !== ALL_TEAMS && !decisionMembers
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
            onClick={handleOpenRankedPlayer}
        />
    ), [handleOpenRankedPlayer])
    const rankingListRef = useRef<VirtualListRef>(null)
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
    const { data: newsData, loading: newsLoading, error: newsError, refreshIfStale: retryFeed } = useFocusAsyncData(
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
    const { data: rosterPlayerIds, error: rosterError, refreshIfStale: retryRoster } = useFocusAsyncData(
        () => current && currentLeague ? getMyDynastyNewsPlayerIds(current.id, currentLeague.id) : Promise.resolve([]),
        [current?.id, currentLeague?.id, user?.id],
        { staleMs: 5 * 60_000, enabled: section === 'news' && feed === 'news' },
    )
    const retryNews = () => {
        void retryFeed()
        // My players already reads the roster as part of fetching its articles.
        if (feed === 'news') void retryRoster()
    }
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
        <div className={styles.footer}>
            {unlistedCount > 0 ? (
                <span className={styles.unlistedText}>
                    {unlistedCount === 1 ? '1 rostered player is not in this view.' : `${unlistedCount} rostered players are not in this view.`}
                </span>
            ) : null}
            {rankings.loadMoreError ? (
                <button type="button" className={styles.footerRetry} onClick={() => void rankings.retryLoadMore()} aria-label="Retry rankings">
                    <MaterialIcons name="refresh" size={controlSize.icon.sm} color={colors.primaryDark} />
                    <span className={styles.footerRetryText}>Retry rankings</span>
                </button>
            ) : null}

        </div>
    )

    return (
            <div className={styles.contentWrap} style={{ paddingLeft: padX, paddingRight: padX }}>
                <div className={styles.body}>
                <RetainedPanel active={section === 'rankings'}>
                    <div className={styles.body}>
                        <div className={styles.controlRow}>
                            <SegmentedControl<DynastyRankingView>
                                value={rankings.view}
                                onChange={rankings.setView}
                                options={[
                                    { label: '5-Year Points', value: 'five-year' },
                                    { label: '3-Year Points', value: 'three-year' },
                                    { label: 'Rookies & Picks', value: 'rookies-picks' },
                                ]}
                                aria-label="Dynasty ranking views"
                                idBase="dynasty-ranking-view"
                                scrollable
                            />
                        </div>
                        <div className={styles.searchRow}>
                            <Input
                                value={rankings.query}
                                onChange={rankings.setQuery}
                                placeholder="Search rankings"
                                leftIcon="search"
                                autoCorrect={false}
                                aria-label="Search dynasty rankings"
                                containerStyle={SEARCH_FIELD}
                            />
                            {decisionMembers?.length ? (
                                <div className={styles.teamFilter}>
                                    <FilterSelect
                                        label="League team"
                                        variant="chip"
                                        value={team ? team.id : ALL_TEAMS}
                                        options={teamOptions}
                                        onChange={setTeamId}
                                    />
                                </div>
                            ) : null}
                        </div>
                        {team && teamError ? <ErrorBanner message={`Could not load the ${teamName} roster. Tap to retry.`} onRetry={retryRankings} /> : null}
                        {!rankingsLoadError && (rankings.error || membersError) ? <ErrorBanner message="Rankings could not refresh. Tap to retry." onRetry={retryRankings} /> : null}
                        <DeferredContent ready={!rankings.loading || rankings.players.length > 0 || Boolean(rankings.error)}>
                        {rankingsLoadError ? (
                            <div className={styles.errorState}>
                                <MaterialIcons name="error-outline" size={26} color={colors.danger} />
                                <span className={styles.errorTitle}>Rankings could not load</span>
                                <span className={styles.errorText}>{rankingsLoadError.message}</span>
                                <Button title="Retry" icon="refresh" aria-label="Retry rankings" onClick={retryRankings} />
                            </div>
                        ) : (
                            <Card padding="none" elevated="none" style={RANKING_CARD}>
                                <SectionBand label="Dynasty rankings" detail={<span className={styles.bandDetail}>{shownPlayers.length}</span>} />
                                <VirtualList
                                    {...rankingScroll}
                                    ref={rankingListRef}
                                    className={styles.list}
                                    data={shownPlayers}
                                    keyExtractor={(player) => player.rankingId}
                                    ItemSeparatorComponent={ItemSeparator}
                                    contentClassName={shownPlayers.length === 0 && !rankings.loading ? styles.emptyContainer : undefined}
                                    renderItem={renderRankingRow}
                                    ListEmptyComponent={emptyRankings}
                                    ListFooterComponent={rankingFooter}
                                    onEndReached={rankings.loadMore}
                                    onEndReachedThreshold={0.4}
                                />
                            </Card>
                        )}
                        </DeferredContent>
                    </div>
                </RetainedPanel>
                <RetainedPanel active={section === 'news'}>
                    <ScrollArea
                        contentClassName={styles.newsContent}
                    >
                        <div className={styles.controlRow}>
                            <SegmentedControl<NewsFeed>
                                value={feed}
                                onChange={setFeed}
                                options={[
                                    { label: 'All news', value: 'news' },
                                    { label: 'My players', value: 'my-news', badge: myNews.length },
                                ]}
                                aria-label="News feed"
                                idBase="dynasty-news-feed"
                                scrollable
                            />
                        </div>
                        {newsError || (feed === 'news' && rosterError) ? (
                            <ErrorBanner message="Failed to load news. Tap to retry." onRetry={retryNews} />
                        ) : null}

                        <DeferredContent ready={activeNewsHydrated}>
                        {activeNewsHydrated ? (
                            <Card padding="none" elevated="none" style={LIST_CARD}>
                                <SectionBand label={feed === 'my-news' ? 'My players' : 'All dynasty news'} detail={<span className={styles.bandDetail}>{activeNews.length}</span>} />
                                <div className={styles.newsList}>
                                    {activeNews.length === 0 ? (
                                        <EmptyState message={emptyNewsMessage} fullScreen={false} />
                                    ) : (
                                        activeNews.map((item, index) => (
                                            <div key={item.id} className={styles.newsItem}>
                                                <NewsRow item={item} dateLabel={formatDate(item.publishedAt, timezone)}
                                                    onYourTeam={feed === 'news' && item.playerId != null && myNewsPlayerIds.has(item.playerId)} />
                                                {index < activeNews.length - 1 ? <div className={styles.separator} /> : null}
                                            </div>
                                        ))
                                    )}
                                </div>
                            </Card>
                        ) : null}
                        </DeferredContent>
                    </ScrollArea>
                </RetainedPanel>
                </div>
            </div>
    )
}
