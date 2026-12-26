import { Badge } from '@/components/ui/Badge'
import type { ReactNode } from 'react'
import MaterialIcons from '@/components/ui/MaterialIcons'
import type { Matchup } from '@/lib/scoring'
import { alpha, componentTokens, colors, controlSize } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './ScoreCard.module.css'
import { formatPoints } from '@/lib/format'

const COMPACT_BADGE = { paddingBlock: componentTokens.badge.outlinedCompact.paddingVertical }
const COUNT_LABEL = componentTokens.badge.countLabel
const COMPACT_BADGE_LABEL = { fontSize: COUNT_LABEL.fontSize, lineHeight: `${COUNT_LABEL.lineHeight}px`, fontWeight: COUNT_LABEL.fontWeight }

export function ScoreCard({ matchup, compact = false, children, onPreviousMatchup, onNextMatchup }: {
    matchup: Matchup
    compact?: boolean
    children?: ReactNode
    onPreviousMatchup?: () => void
    onNextMatchup?: () => void
}) {
    const myPts = matchup.myPoints ?? 0
    const oppPts = matchup.opponentPoints ?? 0
    const iWinning = myPts > oppPts
    const oppWinning = oppPts > myPts

    let statusLabel = 'In Progress'
    let statusTint: string = colors.primary
    let statusText: string = colors.primaryDark
    if (matchup.isFinalized) {
        if (matchup.iWon === true) {
            statusLabel = 'Win'
            statusTint = colors.success
            statusText = colors.successDark
        } else if (matchup.iWon === false) {
            statusLabel = 'Loss'
            statusTint = colors.danger
            statusText = colors.dangerDark
        } else {
            statusLabel = 'Tie'
            statusTint = colors.textMuted
            statusText = colors.textMuted
        }
    }

    const firstWeek = matchup.roundStartWeek ?? matchup.weekNumber
    const lastWeek = matchup.roundEndWeek ?? matchup.weekNumber
    const weekLabel = firstWeek === lastWeek ? `Week ${firstWeek}` : `Weeks ${firstWeek}–${lastWeek}`

    return (
        <div data-testid="matchup-score-card" className={compact ? styles.cardCompact : styles.card}>
            <div className={compact ? styles.headerCompact : styles.header}>
                <span className={styles.week} role="heading" aria-level={2} aria-label={`${weekLabel} matchup`}>
                    {weekLabel.toUpperCase()}
                </span>
                <Badge size="outlined" variant="solid" label={statusLabel} color={alpha(statusTint, 0.1)} textColor={statusText}
                    style={{ ...compact ? COMPACT_BADGE : null, borderColor: alpha(statusTint, 0.31) }}
                    textStyle={{ letterSpacing: componentTokens.badge.scoreLetterSpacing, ...compact ? COMPACT_BADGE_LABEL : null }}
                />
            </div>

            <div className={compact ? styles.teamsCompact : styles.teams}>
                {onPreviousMatchup ? <button type="button" aria-label="Previous matchup" onClick={onPreviousMatchup} className={styles.navigation}>
                    <MaterialIcons name="arrow-back" size={controlSize.icon.lg} color={colors.textMuted} />
                </button> : null}
                <div data-testid="matchup-team-left" className={styles.side}>
                    <span className={cx(styles.teamName, compact && styles.teamNameCompact)}>{matchup.myTeamName}</span>
                    <span className={styles.record}>{`${matchup.myWins ?? 0}-${matchup.myLosses ?? 0}`}</span>
                </div>

                <div data-testid="matchup-team-right" className={styles.sideRight}>
                    <span className={cx(styles.teamName, compact && styles.teamNameCompact, styles.textRight)}>{matchup.opponentTeamName}</span>
                    <span className={styles.record}>{`${matchup.opponentWins ?? 0}-${matchup.opponentLosses ?? 0}`}</span>
                </div>
                {onNextMatchup ? <button type="button" aria-label="Next matchup" onClick={onNextMatchup} className={styles.navigation}>
                    <MaterialIcons name="arrow-forward" size={controlSize.icon.lg} color={colors.textMuted} />
                </button> : null}
            </div>
            <div className={compact ? styles.scoresCompact : styles.scores}>
                <span className={cx(styles.score, compact && styles.scoreCompact, iWinning ? styles.scoreWin : styles.scoreLose)}>
                    {formatPoints(matchup.myPoints)}
                </span>
                <span className={cx(styles.score, styles.textRight, compact && styles.scoreCompact, oppWinning ? styles.scoreWin : styles.scoreLose)}>
                    {formatPoints(matchup.opponentPoints)}
                </span>
            </div>
            {children}
        </div>
    )
}
