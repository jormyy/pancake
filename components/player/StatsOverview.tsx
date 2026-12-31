import { formatAvgPoints } from '@/lib/format-points'
import { StatCell } from '@/components/ui/StatCell'
import type { ReactNode } from 'react'
import { cx } from '@/lib/cx'
import styles from './StatsOverview.module.css'
import type { PlayerSeasonAverages } from '@/lib/players'

type Props = {
    averages: PlayerSeasonAverages | null
    seasonYear: number

    avgFantasyPoints?: number | null
    showFantasy?: boolean
    loading?: boolean
    includesLive?: boolean
    columns: number
    seasonControl?: ReactNode
    actions?: ReactNode
    embedded?: boolean
}

export function StatsOverview({ averages, seasonYear, avgFantasyPoints = null, columns, seasonControl, loading = false, includesLive = false, actions, embedded = false, showFantasy = avgFantasyPoints != null }: Props) {
    const cells = [
        showFantasy ? { label: 'FP/G', value: averages ? formatAvgPoints(avgFantasyPoints) : '—', lead: true } : null,
        { label: 'GP', value: averages ? String(averages.gamesPlayed) : '—' },
        { label: 'MIN', value: averages?.avgMinutesPlayed?.toFixed(1) ?? '—' },
        { label: 'PTS', value: averages ? averages.avgPoints.toFixed(1) : '—' },
        { label: 'REB', value: averages ? averages.avgRebounds.toFixed(1) : '—' },
        { label: 'AST', value: averages ? averages.avgAssists.toFixed(1) : '—' },
        { label: 'STL', value: averages ? averages.avgSteals.toFixed(1) : '—' },
        { label: 'BLK', value: averages ? averages.avgBlocks.toFixed(1) : '—' },
        { label: '3PM', value: averages ? averages.avgThreePointersMade.toFixed(1) : '—' },
        { label: 'TO', value: averages ? averages.avgTurnovers.toFixed(1) : '—' },
    ].filter((cell): cell is { label: string; value: string; lead?: boolean } => cell != null)
    const basis = `${100 / columns}%` as `${number}%`
    return (
        <div className={styles.section} aria-busy={loading}>
            {embedded ? null : (
                <div className={styles.heading}>
                    <div className={styles.headingCopy}>
                    <span className={styles.title} role="heading" aria-level={2}>{seasonControl ? 'Season averages' : `${seasonYear - 1}–${String(seasonYear).slice(2)} averages`}{includesLive ? ' · Live' : ''}</span>
                    </div>
                    {actions}
                    {seasonControl}
                </div>
            )}
            <div className={cx(styles.grid, embedded && styles.gridEmbedded)}>
                {cells.map(({ label, value, lead }) => (
                    <div key={label} className={styles.cell} style={{ flexBasis: basis, maxWidth: basis }} aria-label={`${value} ${label === 'FP/G' ? 'fantasy points per game' : label}`}>
                        <StatCell variant="summary" value={value} highlight={lead} />
                        <span className={cx(styles.cellLabel, lead && styles.cellLabelLead)}>{label}</span>
                    </div>
                ))}
            </div>
        </div>
    )
}
