import type { SnakePick } from '@/lib/rookieDraft'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { cx } from '@/lib/cx'
import styles from './RookiePickRow.module.css'

/** The row's column classes, which the room's header row shares. */
export { styles as rookiePickRowStyles }

export function RookiePickRow({
    item,
    myMemberId,
    nextPick,
}: {
    item: SnakePick
    myMemberId?: string
    nextPick: SnakePick | null
}) {
    const isMe = item.memberId === myMemberId
    const isSkipped = !!item.skippedAt
    const isOnClock = !item.player && !isSkipped && nextPick?.overallPick === item.overallPick
    const viaTeam = item.originalMemberId && item.originalMemberId !== item.memberId ? item.originalTeamName ?? 'another team' : null
    const swap = rookiePickSwapLabel(item)

    return (
        <div className={cx(styles.pickRow, isMe && styles.pickRowMe, isOnClock && styles.pickRowOnClock)}>
            <span className={cx(styles.pickNum, isMe && styles.meText)}>
                {item.overallPick}
            </span>
            <div className={styles.pickTeam}>
                {/* Team names run to 40 characters and the cell is about 83px wide on a phone, so they wrap rather than truncate. */}
                <span className={cx(styles.pickTeamName, isMe && styles.meText)}>
                    {item.teamName}
                </span>
                {viaTeam ? <span className={styles.pickVia}>via {viaTeam}</span> : null}
                {swap ? <span className={cx(styles.pickSwap, swap.status === 'exercised' && styles.pickSwapUsed)}
                    aria-label={swap.description}>{swap.label}</span> : null}
                {item.round > 1 && item.pickInRound === 1 ? (
                    <span className={styles.pickRoundStart}>Round {item.round}</span>
                ) : null}
            </div>
            {item.player ? (
                <div className={styles.pickPlayerCell}>
                    <PlayerRowContent name={item.player.displayName} nbaId={item.player.nbaId} team={item.player.nbaTeam} playerId={item.player.id} yearsExp={item.player.yearsExp} careerGames={item.player.careerGames} injuryStatus={item.player.injuryStatus}
                        positions={item.player.position ? [item.player.position] : []} />
                </div>
            ) : isSkipped ? (
                <span className={styles.pickSkipped}>Skipped</span>
            ) : (
                <span className={cx(styles.pickPlayer, isOnClock && styles.onClockText)}>
                    {isOnClock ? '▶ On the clock' : '—'}
                </span>
            )}
        </div>
    )
}

function rookiePickSwapLabel(item: SnakePick): { status: string; label: string; description: string } | null {
    const swap = item.swap
    if (!swap) return null
    const holder = swap.holderTeamName ?? 'A team'
    const other = swap.counterpartyTeamName ?? 'another team'
    if (swap.status === 'exercised') {
        return { status: swap.status, label: 'Swap used', description: `${holder} swapped picks with ${other}.` }
    }
    if (swap.status === 'unused') {
        return { status: swap.status, label: 'Swap not used', description: `${holder} kept its pick; the swap with ${other} was not better.` }
    }
    return { status: swap.status, label: 'Swap pending', description: `${holder} can swap picks with ${other} when the draft starts.` }
}
