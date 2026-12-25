import MaterialIcons from '@/components/ui/MaterialIcons'
import type { DynastyTradeAnalysis } from '@/core/src/dynasty/decisionEngine'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { tradeComparison } from '@/lib/trade-estimates'
import { colors, controlSize, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './TradeValueCard.module.css'

type TeamValue = { memberId: string; total: number; net: number }

function tradeVerdict(analysis: DynastyTradeAnalysis, myMemberId: string, participantName: (memberId: string) => string) {
    const comparison = tradeComparison(analysis.teams)
    const winner = comparison.totals.find((team) => team.memberId === comparison.winnerMemberId)
    if (!winner) return 'Even trade'
    const margin = Math.round(Math.abs(winner.net))
    if (margin === 0) return 'Even trade'
    return winner.memberId === myMemberId ? `You win by ${margin}` : `${participantName(winner.memberId)} wins by ${margin}`
}

export function TradeValueCard({
    analysis,
    offline = false,
    loading,
    updating = false,
    error,
    empty,
    myMemberId,
    participantIds,
    participantName,
    detailsOpen = false,
    onToggleDetails,
    onRetry,
}: {
    analysis: DynastyTradeAnalysis | null
    offline?: boolean
    loading: boolean
    updating?: boolean
    error?: string | null
    empty: boolean
    myMemberId: string
    participantIds: string[]
    participantName: (memberId: string) => string
    detailsOpen?: boolean
    onToggleDetails?: () => void
    onRetry?: () => void
}) {
    const shown = !empty && !offline && !loading && analysis && analysis.teams.length > 0 ? analysis : null
    const name = (memberId: string) => memberId === myMemberId ? 'You' : participantName(memberId)
    const teams: TeamValue[] = shown ? tradeComparison(shown.teams).totals : []
    const ordered = [
        ...participantIds.flatMap((memberId) => teams.filter((team) => team.memberId === memberId)),
        ...teams.filter((team) => !participantIds.includes(team.memberId)),
    ]
    const detailsButton = shown && onToggleDetails ? (
        <button
            type="button"
            className={styles.detailsButton}
            onClick={onToggleDetails}
            aria-label={detailsOpen ? 'Hide trade value details' : 'Show trade value details'}
            aria-expanded={detailsOpen}
            data-testid="trade-value-details"
            id="trade-value-details"
        >
            <span className={styles.detailsText}>Details</span>
            <MaterialIcons name={detailsOpen ? 'expand-less' : 'expand-more'} size={controlSize.icon.sm} color={colors.primaryDark} />
        </button>
    ) : null

    return (
        <Card padding="none" elevated="none" style={{ overflow: 'hidden' }}>
            <SectionBand label="Trade value" detail={detailsButton} style={detailsButton ? { paddingTop: spacing.none, paddingBottom: spacing.none } : undefined} />
            <div className={styles.body} aria-live="polite" data-testid="trade-value">
                {shown ? (
                    <>
                        <span className={styles.verdict}>{updating ? 'Updating values…' : tradeVerdict(shown, myMemberId, participantName)}</span>
                        {ordered.length === 2 ? (
                            <TwoTeamBar left={ordered[0]} right={ordered[1]} leftName={name(ordered[0].memberId)} rightName={name(ordered[1].memberId)} />
                        ) : (
                            <div className={styles.teamList}>
                                {ordered.map((team) => <TeamNetRow key={team.memberId} team={team} label={name(team.memberId)}
                                    scale={Math.max(1, ...ordered.map((entry) => Math.abs(entry.net)))} />)}
                            </div>
                        )}
                    </>
                ) : offline && !empty ? (
                    <div className={styles.placeholderRow}>
                        <span className={styles.placeholder}>Estimate unavailable offline. Reconnect to refresh.</span>
                    </div>
                ) : error && !empty ? (
                    <button type="button" className={cx(styles.placeholderRow, styles.retry)} onClick={onRetry} disabled={!onRetry}
                        aria-label="Could not value this trade. Tap to retry.">
                        <span className={cx(styles.placeholder, styles.twoLines)}>Could not value this trade. Tap to retry.</span>
                    </button>
                ) : (
                    <div className={styles.placeholderRow}>
                        <span className={cx(styles.placeholder, styles.oneLine)}>
                            {empty ? 'Add players or picks to see the value.' : 'Updating values…'}
                        </span>
                        <div className={styles.bar}><div className={styles.barEmpty} /></div>
                    </div>
                )}
            </div>
        </Card>
    )
}

function TwoTeamBar({ left, right, leftName, rightName }: { left: TeamValue; right: TeamValue; leftName: string; rightName: string }) {
    const leftValue = Math.max(0, left.total)
    const rightValue = Math.max(0, right.total)
    const even = leftValue + rightValue === 0
    return (
        <div className={styles.twoTeam} aria-label={`${leftName} get ${Math.round(left.total)}. ${rightName} get ${Math.round(right.total)}.`}>
            <div className={styles.bar}>
                <div className={styles.barLeft} style={{ flex: even ? 1 : leftValue }} />
                <div className={styles.barRight} style={{ flex: even ? 1 : rightValue }} />
            </div>
            <div className={styles.sides}>
                <span className={cx(styles.sideName, styles.sideLeft)}>{leftName} {Math.round(left.total)}</span>
                <span className={cx(styles.sideName, styles.sideRight)}>{rightName} {Math.round(right.total)}</span>
            </div>
        </div>
    )
}

function TeamNetRow({ team, label, scale }: { team: TeamValue; label: string; scale: number }) {
    const net = Math.round(team.net)
    const share = Math.abs(team.net) / scale
    return (
        <div className={styles.teamRow}>
            <div className={styles.teamLine}>
                <span className={styles.teamName}>{label}</span>
                <span className={cx(styles.teamNet, net < 0 && styles.negative)}>{net > 0 ? `+${net}` : `${net}`}</span>
            </div>
            <div className={styles.bar}>
                <div className={net < 0 ? styles.barNegative : styles.barLeft} style={{ flex: share }} />
                <div className={styles.barSpace} style={{ flex: 1 - share }} />
            </div>
        </div>
    )
}
