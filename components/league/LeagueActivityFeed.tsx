import { CompletedTradeActivityCard } from '@/components/league/CompletedTradeActivityCard'
import { formatLeagueDateTime } from '@/lib/timezone'
import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { TradePlayerLink } from '@/components/trades/TradePlayerLink'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { TradePickLabel } from '@/components/trades/TradePickLabel'
import { orderTradeAssets } from '@/lib/trade-assets'
import { TabEntryContext } from '@/contexts/kept-tab'
import { BeforeTradePlayer, useTradePlayerReturn } from '@/hooks/use-trade-player-return'
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh'
import { useScreenStatusScroll } from '@/components/ui/ScreenStatusOverlay'
import { SectionBand } from '@/components/ui/SectionBand'
import { VirtualList, type ScrollMetrics, type VirtualListRef } from '@/components/ui/VirtualList'
import { useCallback, useContext, useMemo, useRef } from 'react'
import { TransactionRow, TRANSACTION_LABELS, activityEventCategory, organizeActivity } from '@/lib/transactions'
import { alpha, colors, controlSize, spacing, TX_COLORS } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { ItemSeparator } from '@/components/ItemSeparator'
import { StatusEmptyState } from '@/components/EmptyState'
import { Avatar } from '@/components/Avatar'
import { Badge } from '@/components/Badge'
import styles from './LeagueActivityFeed.module.css'

import { usePageMetrics } from '@/components/ui'

const PLAYER_LINK_TYPES = new Set(['trade_in', 'trade_out', 'waiver_add', 'fa_add', 'waiver_drop', 'fa_drop'])

function ActivityRow({ item, isMe, myMemberId }: { item: TransactionRow; isMe: boolean; myMemberId?: string }) {
    const timezone = useLeagueTimezone()
    const color = TX_COLORS[item.transactionType] ?? colors.textMuted
    const baseLabel = item.transactionType === 'commissioner_announcement' ? 'Commissioner' : TRANSACTION_LABELS[item.transactionType] ?? activityEventCategory(item.transactionType)
    const label = item.bidAmount != null ? `${baseLabel} $${item.bidAmount}` : baseLabel
    const avatarSize = controlSize.avatar.md
    if (item.transactionType === 'trade_completed') {
        return <CompletedTradeActivityCard item={item} myMemberId={myMemberId} padX={spacing.lg} />
    }
    const right = (
        <div className={styles.txRight}>
            <Badge label={label} color={color} variant="soft" />
            <span className={styles.txTime}>{formatLeagueDateTime(item.occurredAt, timezone)}</span>
        </div>
    )
    if (item.isSystem) {
        const announcement = item.transactionType === 'commissioner_announcement'
        return (
            <div className={cx(styles.txRow, isMe && styles.txRowMe)}>
                <Avatar
                    name={item.title ?? item.playerName}
                    color={alpha(color, 0.22)}
                    textColor={colors.textPrimary}
                    size={avatarSize}
                />
                <div className={styles.txInfo}>
                    <span className={styles.txPlayer}>{item.title ?? item.playerName}</span>
                    <span className={cx(styles.txTeam, !announcement && styles.twoLines)}>
                        {item.body ?? item.teamName}
                        {isMe ? <span className={styles.meTag}> (you)</span> : null}
                    </span>
                    {orderTradeAssets(item.tradePlayers ?? []).map(player => <span key={player.playerId} className={cx(styles.txTeam, styles.oneLine)}>{player.playerName} · {player.fromTeamName} → {player.toTeamName}</span>)}
                    {orderTradeAssets(item.tradePicks ?? []).map(pick => <TradePickLabel key={pick.pickId} pick={pick} context={{
                        viewerMemberId: myMemberId ?? '',
                        memberNames: { [pick.fromMemberId ?? '']: pick.fromTeamName, [pick.toMemberId ?? '']: pick.toTeamName },
                    }} />)}
                </div>
                {right}
            </div>
        )
    }

    const playerProps = { name: item.playerName, nbaId: item.nbaId, team: item.nbaTeam, positions: item.eligiblePositions,
        yearsExp: item.yearsExp, careerGames: item.careerGames, injuryStatus: item.injuryStatus,
        stats: `${item.teamName}${isMe ? ' (you)' : ''}` }
    return (
        <div className={cx(styles.txRow, isMe && styles.txRowMe)}>
            {PLAYER_LINK_TYPES.has(item.transactionType) && item.playerId
                ? <TradePlayerLink {...playerProps} playerId={item.playerId} />
                : <PlayerRowContent {...playerProps} playerId={item.playerId} />}
            {right}
        </div>
    )
}

export function ActivityFeed({
    transactions,
    myMemberId,
    onLoadMore,
    onRefresh,
    refreshing,
    hasMore,
    loading,
    loadingMore,
    loadMoreError,
}: {
    transactions: TransactionRow[]
    myMemberId?: string
    onLoadMore?: () => void
    onRefresh?: () => void | Promise<void>
    refreshing?: boolean
    hasMore?: boolean
    loading?: boolean
    loadingMore?: boolean
    loadMoreError?: string | null
}) {
    const statusScroll = useScreenStatusScroll()
    const entry = useContext(TabEntryContext)
    const { remember, track, view } = useTradePlayerReturn(JSON.stringify(['league-activity', myMemberId, entry]))
    const list = useRef<VirtualListRef>(null)
    // WebKit initially sizes offscreen cards as single rows, clamping a mount-time scroll to zero.
    const pendingOffset = useRef(view?.scrollTop)
    const restore = useCallback(() => {
        if (pendingOffset.current) list.current?.scrollToOffset({ offset: pendingOffset.current })
    }, [])
    const pullRefresh = usePullToRefresh<ScrollMetrics>(onRefresh, Boolean(refreshing), event => {
        pendingOffset.current = undefined
        statusScroll.onScroll(event)
        track(event)
    })
    const { padX } = usePageMetrics()
    const organized = useMemo(() => organizeActivity(transactions), [transactions])

    const renderItem = useCallback(({ item }: { item: TransactionRow }) => (
        <ActivityRow item={item} isMe={item.memberId === myMemberId} myMemberId={myMemberId} />
    ), [myMemberId])
    const footerRetryMessage = 'League activity could not load more. Select to retry.'

    const ListFooter = loadMoreError ? (
        <button type="button" onClick={onLoadMore} aria-label={footerRetryMessage} aria-live="polite" className={styles.footerAction}>
            <span className={cx(styles.footerText, styles.footerTextDanger)}>
                {footerRetryMessage}
            </span>
        </button>
    ) : hasMore || loadingMore ? (
        <button
            type="button"
            onClick={onLoadMore}
            disabled={loadingMore}
            aria-label={loadingMore ? 'Loading more league activity' : 'Load more league activity'}
            className={styles.footerAction}
        >
            <span className={styles.footerText}>
                Load More
            </span>
        </button>
    ) : null
    const emptyState = loading
        ? {
              message: '',
              description: '',
              'aria-label': 'Loading league activity. Fetching adds, drops, trades, and league updates.',
          }
        : {
              message: 'No transactions yet.',
              description: 'Adds, drops, and trades are listed here.',
              'aria-label': 'No league activity yet. Adds, drops, and trades are listed here.',
          }
    const ListEmpty = <StatusEmptyState loading={loading} {...emptyState} />

    return (
        <div className={styles.column} style={{ paddingInline: padX }}>
            <div className={styles.card}>
                <SectionBand label="Activity" />
                <BeforeTradePlayer.Provider value={() => remember({})}>
                    <VirtualList
                        ref={list}
                        onContentResize={restore}
                        {...pullRefresh}
                        className={styles.list}
                        contentContainerStyle={statusScroll.contentStyle()}
                        data={organized}
                        keyExtractor={(t) => t.id}
                        ItemSeparatorComponent={ItemSeparator}
                        renderItem={renderItem}
                        ListFooterComponent={ListFooter}
                        ListEmptyComponent={ListEmpty}
                    />
                </BeforeTradePlayer.Provider>
            </div>
        </div>
    )
}
