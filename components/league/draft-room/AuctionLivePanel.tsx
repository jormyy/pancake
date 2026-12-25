import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { TaxiAcquisitionChoice } from '@/components/TaxiAcquisitionChoice'

import { MotionPressable } from '@/components/Motion'
import { TextField } from '@/components/ui/TextField'
import { cx } from '@/lib/cx'
import { draftEventTime } from '@/lib/draft-display'
import { formatCountdown } from '@/lib/format'
import type { useAuctionDraftRoomController } from '@/hooks/useAuctionDraftRoomController'

import styles from './AuctionLivePanel.module.css'

type Controller = ReturnType<typeof useAuctionDraftRoomController>

export function AuctionLivePanel({
    controller,
    memberId,
    compact,
}: {
    controller: Controller
    memberId?: string
    compact: boolean
}) {
    const timezone = useLeagueTimezone()
    const state = controller.state
    const nomination = state?.openNomination
    if (!state || !nomination) return null
    const activeBids = state.activeBids
    const paused = state.draft.status === 'paused'
    const budget = memberId ? controller.budgetByMember.get(memberId) : undefined
    const leading = nomination.currentBidderId === memberId
    const leadingTeam = nomination.currentBidderId
        ? controller.budgetByMember.get(nomination.currentBidderId)?.teamName
        : undefined
    const leaderText = nomination.currentBidderId == null
        ? 'No bids yet'
        : leading ? "You're leading" : `${leadingTeam} leads`
    const bidLabel = activeBids.length === 0
        ? 'No bids'
        : `${activeBids.length} bid${activeBids.length === 1 ? '' : 's'}`
    const liveStateLabel = `${nomination.currentBidAmount > 0 ? `$${nomination.currentBidAmount}` : '—'} | ${leaderText} | ${bidLabel}`
    const urgent = !paused && controller.timeLeft > 0 && controller.timeLeft <= 10
    const minimumBid = Math.max(1, nomination.currentBidAmount + 1)
    const remainingBudget = budget?.remaining ?? Infinity
    const bidValue = parseInt(controller.bidText, 10)
    const bidValid = Number.isFinite(bidValue) && bidValue >= minimumBid && bidValue <= remainingBudget
    const bidReady = controller.actionsReady && controller.realtimeConnected && !controller.bidding

    return <>
        <div className={cx(styles.card, compact && styles.cardCompact, urgent && styles.cardUrgent)}>
            <div className={cx(styles.liveLayout, compact && styles.liveLayoutCompact)}>
                <div className={styles.playerInfo}>
                    <span className={styles.cardLabel}>On the block</span>
                    <div className={styles.playerRow}>
                        <PlayerRowContent name={nomination.player?.displayName ?? 'Unknown Player'} nbaId={nomination.player?.nbaId}
                            team={nomination.player?.nbaTeam} age={nomination.player?.age} yearsExp={nomination.player?.yearsExp} careerGames={nomination.player?.careerGames} injuryStatus={nomination.player?.injuryStatus} positions={nomination.player?.position ? [nomination.player.position] : []} />
                    </div>
                </div>
                <div className={cx(styles.bidPanel, compact && styles.bidPanelCompact)}
                    data-testid="auction-live-state" aria-label={liveStateLabel}>
                    <div className={styles.bidRow}>
                        <div className={styles.bidInfo}>
                            <span className={cx(styles.bidAmount, leading && styles.bidAmountLeading)}>
                                {nomination.currentBidAmount > 0 ? `$${nomination.currentBidAmount}` : '—'}
                            </span>
                            <span className={cx(styles.bidLeader, leading && styles.bidLeaderLeading)}>
                                {leaderText}
                            </span>
                        </div>
                        <div className={cx(styles.countdown, urgent && styles.countdownUrgent)}>
                            <span className={cx(styles.countdownText, paused && styles.countdownTextPaused, urgent && styles.countdownTextUrgent)}>
                                {paused ? 'Paused' : formatCountdown(controller.timeLeft)}
                            </span>
                        </div>
                    </div>
                    {!state.draft.isMock && !leading ? <TaxiAcquisitionChoice value={controller.bidToTaxi}
                        onChange={controller.setBidToTaxi} disabled={controller.bidding || paused}
                        label="Receive this auction player into taxi" /> : null}
                    {leading && nomination.currentBidToTaxi ? <span className={styles.meta}>Winning destination: Taxi squad</span> : null}
                    {!leading && (budget?.remaining ?? 0) >= 1 && !paused ? <div className={styles.bidInputRow}>
                        <div className={styles.bidStepGroup}>
                            <MotionPressable className={styles.bidStep}
                                onPress={() => controller.setBidText((value) => String(Math.max(minimumBid, (parseInt(value, 10) || minimumBid) - 1)))}
                                disabled={!bidReady} accessibilityLabel="Decrease bid">
                                <span className={styles.bidStepText}>−</span>
                            </MotionPressable>
                            <TextField className={cx(styles.bidAmountInput, compact && styles.bidAmountInputCompact)}
                                value={controller.bidText} onChangeText={(value) => controller.setBidText(value.replace(/[^0-9]/g, ''))}
                                editable={bidReady} keyboardType="number-pad" selectTextOnFocus accessibilityLabel="Bid amount" />
                            <MotionPressable className={styles.bidStep}
                                onPress={() => controller.setBidText((value) => String(Math.min(
                                    remainingBudget, (parseInt(value, 10) || minimumBid - 1) + 1,
                                )))} disabled={!bidReady} accessibilityLabel="Increase bid">
                                <span className={styles.bidStepText}>+</span>
                            </MotionPressable>
                        </div>
                        <MotionPressable className={cx(styles.bidButton, compact && styles.bidButtonCompact,
                            (controller.bidding || !bidValid) && styles.bidButtonDisabled)}
                            onPress={controller.handleBid}
                            accessibilityLabel={`Bid $${(bidValid ? bidValue : minimumBid).toLocaleString()}`}
                            accessibilityHint="Bidding requires a live draft connection."
                            disabled={!bidReady || !bidValid || leading || controller.timeLeft === 0}>
                            <span className={styles.bidButtonText}>Bid ${(bidValid ? bidValue : minimumBid).toLocaleString()}</span>
                        </MotionPressable>
                    </div> : null}
                </div>
            </div>
            {nomination.nominatingMemberId === memberId && !paused && nomination.currentBidderId == null ?
                <MotionPressable className={styles.withdrawButton} onPress={controller.handleWithdraw}
                    disabled={controller.withdrawing || !controller.actionsReady} accessibilityLabel="Withdraw nomination">
                    <span className={styles.withdrawButtonText}>Withdraw nomination</span>
                </MotionPressable> : null}
        </div>
        <div className={styles.historyPanel}>
            <div className={styles.historyHeader}>
                <span className={styles.historyLabel}>Bid history</span>
                <span className={styles.historyCount}>{bidLabel}</span>
            </div>
            {activeBids.length === 0
                ? <span className={styles.historyEmpty}>No bids yet. Minimum bid is ${minimumBid}.</span>
                : <div className={styles.historyItems}>{activeBids.slice(0, 6).map((bid, index) => {
                    const high = bid.memberId === nomination.currentBidderId && index === 0
                    return <div key={bid.id} className={styles.historyItem}>
                        <div className={cx(styles.orderPill, high && styles.orderPillHigh)}>
                            <span className={cx(styles.orderText, high && styles.orderTextHigh)}>
                                {high ? 'High' : 'Outbid'}
                            </span>
                        </div>
                        <div className={styles.historyInfo}>
                            <span className={styles.historyTeam}>{bid.teamName}</span>
                            <span className={styles.historyMeta}>{draftEventTime(bid.placedAt, timezone) ?? 'Just now'}</span>
                        </div>
                        <span className={cx(styles.historyAmount, high && styles.historyAmountHigh)}>${bid.amount}</span>
                    </div>
                })}</div>}
        </div>
    </>
}
