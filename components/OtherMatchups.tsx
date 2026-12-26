import type { LeagueWeekMatchup } from '@/lib/scoring'
import { formatPoints } from '@/lib/format'
import { orderedMatchups } from '@/lib/matchup-navigation'
import { cx } from '@/lib/cx'
import styles from './OtherMatchups.module.css'

export function OtherMatchups({ matchups, currentMatchupId, onOpen }: { matchups: LeagueWeekMatchup[]; currentMatchupId?: string; onOpen: (id: string) => void }) {
    const others = orderedMatchups(matchups)
    const selectedId = currentMatchupId ?? matchups.find(matchup => matchup.isMine)?.id
    if (!others.length) return null
    return (
        <div className={styles.strip} data-testid="other-matchups">
            <span className={styles.heading} role="heading" aria-level={1}>Other matchups</span>
            <div className={styles.scroller}>
                <div className={styles.entries}>
                    {others.map(matchup => (
                        <button key={matchup.id} type="button" aria-selected={matchup.id === selectedId}
                            aria-current={matchup.id === selectedId ? 'true' : undefined}
                            aria-label={`Open ${matchup.homeTeamName} versus ${matchup.awayTeamName}`}
                            onClick={() => onOpen(matchup.id)} className={cx(styles.entry, matchup.id === selectedId && styles.selected)}>
                            <div className={styles.team}><span className={styles.name}>{matchup.homeTeamName}</span><span className={styles.score}>{formatPoints(matchup.homePoints)}</span></div>
                            <div className={styles.team}><span className={styles.name}>{matchup.awayTeamName}</span><span className={styles.score}>{formatPoints(matchup.awayPoints)}</span></div>
                        </button>
                    ))}
                </div>
            </div>
        </div>
    )
}
