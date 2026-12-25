import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { memo } from 'react'

import { MotionView } from '@/components/Motion'
import { SegmentedControl } from '@/components/ui'
import { VirtualList } from '@/components/ui/VirtualList'
import { cx } from '@/lib/cx'
import { draftEventTime, draftPlayerMeta } from '@/lib/draft-display'

import type { DraftBudget, DraftNomination } from '@/lib/draft'
import type { DraftTab } from '@/hooks/useAuctionDraftRoomController'
import styles from './AuctionDraftSidePanel.module.css'

type Props = {
    tab: DraftTab
    onTabChange: (tab: DraftTab) => void
    budgets: DraftBudget[]
    closedNominations: DraftNomination[]
    budgetByMember: Map<string, DraftBudget>
    wonCountByMember: Map<string, number>
    myMemberId?: string
    compact: boolean
    desktop: boolean

    stacked?: boolean
    historyListHeight: number
}

export const AuctionDraftSidePanel = memo(function AuctionDraftSidePanel({
    tab,
    onTabChange,
    budgets,
    closedNominations,
    budgetByMember,
    wonCountByMember,
    myMemberId,
    compact,
    desktop,
    stacked = false,
    historyListHeight,
}: Props) {
    const timezone = useLeagueTimezone()
    const budgetsCard = budgets.length === 0 ? (
        <div className={styles.empty}><span className={styles.emptyText}>Budgets appear when the draft starts.</span></div>
    ) : (
        <MotionView className={cx(styles.card, compact && styles.cardCompact)} preset="rise" delay={80}>
            {[...budgets]
                .sort((left, right) => right.remaining - left.remaining)
                .map((budget, index) => (
                    <div key={budget.memberId} className={cx(styles.budgetRow, index > 0 && styles.divider)}>
                        <span className={cx(styles.budgetTeam, budget.memberId === myMemberId && styles.meAccent)}>
                            {budget.teamName}{budget.memberId === myMemberId ? ' (you)' : ''}
                        </span>
                        <span className={styles.budgetWon}>{wonCountByMember.get(budget.memberId) ?? 0} won</span>
                        <span className={cx(styles.budgetAmount, budget.memberId === myMemberId && styles.meAccent)}>
                            ${budget.remaining}
                        </span>
                    </div>
                ))}
        </MotionView>
    )
    const historyCard = closedNominations.length === 0 ? (
        <div className={styles.empty}><span className={styles.emptyText}>No players sold yet.</span></div>
    ) : (
        <MotionView className={cx(styles.card, styles.historyCard, compact && styles.cardCompact)} preset="rise" delay={80}>
            <div className={styles.historyFrame} style={{ height: historyListHeight }}>
                <VirtualList
                    data={closedNominations}
                    keyExtractor={(nomination) => nomination.id}
                    renderItem={({ item, index }) => {
                        const winnerTeam = item.winningMemberId
                            ? budgetByMember.get(item.winningMemberId)?.teamName
                            : undefined
                        return (
                            <div className={cx(styles.historyRow, index > 0 && styles.divider)}>
                                <PlayerRowContent name={item.player?.displayName ?? 'Unknown'} nbaId={item.player?.nbaId}
                                    team={item.player?.nbaTeam} age={item.player?.age} yearsExp={item.player?.yearsExp} careerGames={item.player?.careerGames} injuryStatus={item.player?.injuryStatus} positions={item.player?.position ? [item.player.position] : []}
                                    stats={draftPlayerMeta([`#${item.nominationOrder}`, draftEventTime(item.nominatedAt, timezone), item.status === 'sold' ? winnerTeam ?? '—' : 'No bid'])} />
                                {item.status === 'sold' ? <span className={styles.historyPrice}>${item.finalPrice}</span> : null}
                                {item.status === 'no_bid' ? <span className={styles.historyNoBid}>FA</span> : null}
                            </div>
                        )
                    }}
                />
            </div>
        </MotionView>
    )

    if (stacked) {
        return (
            <div className={cx(styles.column, desktop && styles.columnDesktop)}>
                <span className={styles.heading} role="heading" aria-level={2}>Budgets</span>
                {budgetsCard}
                <span className={cx(styles.heading, styles.stackedHeading)} role="heading" aria-level={2}>
                    History ({closedNominations.length})
                </span>
                {historyCard}
            </div>
        )
    }

    return (
        <div className={cx(styles.column, compact && styles.columnCompact, desktop && styles.columnDesktop)}>
            <SegmentedControl<DraftTab>
                variant="tabs"
                value={tab}
                onChange={onTabChange}
                options={[
                    { label: 'Budgets', value: 'budgets' },
                    { label: `History (${closedNominations.length})`, value: 'history' },
                ]}
                accessibilityLabel="Draft board"
                idBase="auction-side-panel"
            />

            {tab === 'budgets' ? budgetsCard : historyCard}
        </div>
    )
})
