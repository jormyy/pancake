import type { Trade } from '@/lib/trades'
import { displayedTradeValues, formatTradeValue } from '@/lib/trade-estimates'
import styles from './SavedTradeEstimate.module.css'

export function SavedTradeEstimate({ trade, myMemberId }: { trade: Trade; myMemberId: string }) {
    const team = displayedTradeValues(trade, myMemberId)
    if (!team) return null
    const { comparison } = team
    const name = (id: string) => trade.participants.find(member => member.memberId === id)?.teamName
        ?? (id === trade.proposerMemberId ? trade.proposerTeamName : trade.recipientTeamName)
    return <div className={styles.estimate} data-testid={`trade-saved-estimate-${trade.id}`}>
        {[...comparison.totals.filter(total => total.memberId === team.memberId), ...comparison.totals.filter(total => total.memberId !== team.memberId)].map(total => <span key={total.memberId} className={styles.value}>{name(total.memberId)}: {formatTradeValue(total.total)} · Net {total.net > 0 ? '+' : ''}{formatTradeValue(total.net)}</span>)}
        <span className={styles.value}>{comparison.fair ? 'Fair' : `${name(comparison.winnerMemberId!)} wins`} · {formatTradeValue(comparison.gapPercent)}% gap</span>
    </div>
}
