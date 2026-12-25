import { formatLeagueDateTime } from '@/lib/timezone'
import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { useRef } from 'react'

import { MotionPressable } from '@/components/Motion'
import { TextField } from '@/components/ui/TextField'
import { textStyles } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { draftPlayerMeta } from '@/lib/draft-display'
import { NOMINATION_ORDER_MODE_LABELS } from '@/lib/draft'

import type { useAuctionDraftRoomController } from '@/hooks/useAuctionDraftRoomController'
import styles from './AuctionIdlePanel.module.css'

type Controller = ReturnType<typeof useAuctionDraftRoomController>

export function AuctionIdlePanel({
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
    if (!state) return null
    const { draft, order, currentNominatorMemberId } = state
    const isPaused = draft.status === 'paused'
    const isMyTurn = currentNominatorMemberId === memberId
    const currentNominatorTeam = order.find((item) => item.memberId === currentNominatorMemberId)?.teamName ?? 'Unknown'

    let content
    if (draft.status === 'pending') {

        content = <div className={styles.waitingRow}>
            <span className={styles.waitingTeam}>Draft hasn&apos;t started</span>
            <span className={styles.waitingText}>{draft.scheduledAt ? `Starts ${formatLeagueDateTime(draft.scheduledAt, timezone)}` : 'The commissioner starts the draft.'}</span>
        </div>
    } else if (isPaused) {
        content = <div className={styles.waitingRow}>
            <span className={styles.waitingTeam}>Draft paused</span>
            <span className={styles.waitingText}>Commissioner will resume the clock.</span>
        </div>
    } else if (!isMyTurn) {
        content = <div className={styles.waitingRow}>
            <ConnectionHint connected={controller.realtimeConnected} failed={Boolean(controller.loadError)} text="Waiting for" fallback="Reconnecting live draft"
                className={styles.waitingText} height={textStyles.body.lineHeight} />
            <span className={cx(styles.waitingTeam, styles.oneLine)}>{currentNominatorTeam}</span>
            <span className={styles.waitingText}>to nominate</span>
        </div>
    } else {
        content = <>
            <span className={styles.yourTurnBanner}>Your turn to nominate</span>
            <ConnectionHint connected={controller.realtimeConnected} failed={Boolean(controller.loadError)}
                text={`Nomination order: ${NOMINATION_ORDER_MODE_LABELS[draft.nominationOrderMode]}`}
                fallback="Reconnecting live draft. Nominations stay disabled."
                className={styles.nominationModeHint} height={textStyles.meta.lineHeight * 2} />
            {controller.nominating ? <>
                <TextField className={styles.searchInput} value={controller.searchQuery}
                    onChangeText={controller.setSearchQuery} placeholder="Search player name..."
                    autoFocus editable={controller.actionsReady && controller.realtimeConnected} accessibilityLabel="Search player name" />
                <div className={styles.results}>
                    {controller.searchResults.length > 0 ? controller.searchResults.map(item => (
                        <MotionPressable key={item.id} className={styles.playerResult}
                            onPress={() => controller.handleNominate(item.id)} disabled={controller.submittingNom || !controller.actionsReady || !controller.realtimeConnected}
                            accessibilityLabel={`Nominate ${item.display_name ?? 'player'}`}>
                            <PlayerRowContent name={item.display_name ?? 'Player'} nbaId={item.nba_id} team={item.nba_team}
                                positions={item.position ? [item.position] : []} age={item.age} yearsExp={item.years_exp} careerGames={item.career_regular_season_games} injuryStatus={item.injury_status}
                                stats={draftPlayerMeta([item.dynasty_rank != null ? `#${item.dynasty_rank}` : null])} />
                            <span className={styles.nominateLabel}>Nominate</span>
                        </MotionPressable>
                    )) : controller.searchError
                        ? <span className={styles.emptySearch}>Search failed. Keep typing or try again.</span>
                        : controller.searchQuery.length > 0 && !controller.searchLoading
                            ? <span className={styles.emptySearch}>No players found</span> : null}
                </div>
                <MotionPressable className={styles.cancelButton} onPress={controller.cancelNominating} accessibilityLabel="Cancel nomination search">
                    <span className={styles.cancelText}>Cancel</span>
                </MotionPressable>
            </> : <MotionPressable className={styles.nominateButton} onPress={() => controller.setNominating(true)}
                disabled={!controller.actionsReady || !controller.realtimeConnected} accessibilityLabel="Search and nominate a player">
                <span className={styles.nominateButtonText}>Search & Nominate a Player</span>
            </MotionPressable>}
        </>
    }

    return <div className={cx(styles.card, compact && styles.cardCompact)}>{content}</div>
}

function ConnectionHint({ connected, failed, text, fallback, className, height }: {
    connected: boolean; failed: boolean; text: string; fallback: string; className: string; height: number
}) {
    const hasConnected = useRef(connected)
    if (connected) hasConnected.current = true
    const reconnecting = !connected && (hasConnected.current || failed)
    return <span className={cx(className, styles.hint)} style={{ minHeight: height }} aria-live="polite">{reconnecting ? fallback : text}</span>
}
