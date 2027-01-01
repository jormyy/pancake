import { LockedActionExplanation } from '@/components/roster/LockedAssetNotice'
import type { AssetLock } from '@/lib/locked-assets'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import MaterialIcons from '@/components/ui/MaterialIcons'
import type { ComponentProps } from 'react'

import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { Sheet } from '@/components/ui/Sheet'
import { colors, controlSize } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './PlayerPreviewSheet.module.css'
import { formatAvgPoints, formatStat } from '@/lib/format'
import type { RosterAverage } from '@/lib/roster-stats'

type IconName = ComponentProps<typeof MaterialIcons>['name']

export type RosterSheetAction = {
    key: string
    label: string
    icon: IconName
    onClick: () => void
    tone?: 'default' | 'danger'
    disabled?: boolean
    'aria-label'?: string
}

function statCells(avgFpts: number | undefined, stats: RosterAverage | undefined): [string, string][] {
    const fmt = (value: number | null | undefined) => (value == null ? '—' : formatStat(value))
    return [
        ['FP', formatAvgPoints(avgFpts ?? 0)],
        ['MIN', fmt(stats?.avg_minutes_played ?? 0)],
        ['PTS', fmt(stats?.avg_points)],
        ['REB', fmt(stats?.avg_rebounds)],
        ['AST', fmt(stats?.avg_assists)],
        ['STL', fmt(stats?.avg_steals)],
        ['BLK', fmt(stats?.avg_blocks)],
        ['3PM', fmt(stats?.avg_three_pointers_made)],
        ['TO', fmt(stats?.avg_turnovers)],
        ['GP', stats?.games_played == null ? '—' : String(Math.round(stats.games_played))],
    ]
}

export type PlayerPreview = {
    name: string
    nbaId?: string | null
    team?: string | null
    positions: readonly string[]
    birthdate?: string | null
    yearsExp?: number | null
    careerGames?: number | null
    injuryStatus?: string | null
    onTaxi?: boolean

    status?: string | null
    locks?: readonly AssetLock[]
}

export function PlayerPreviewSheet({
    player,
    avgFpts,
    stats,
    averages = 'ready',
    onRetryAverages,
    actions,
    onClose,
}: {
    player: PlayerPreview | null
    avgFpts?: number
    stats?: RosterAverage
    averages?: 'ready' | 'loading' | 'failed'
    onRetryAverages?: () => void
    actions: RosterSheetAction[]
    onClose: () => void
}) {
    const locks = player?.locks ?? []
    const status = player?.status ?? null
    const line = averages === 'ready' ? `${formatAvgPoints(avgFpts ?? 0)} FP · ${formatStat(stats?.avg_minutes_played ?? 0)} mins`
        : averages === 'loading' ? 'Loading averages…' : '— FP · — mins'

    return (
        <Sheet visible={player != null} onClose={onClose} title={player?.name ?? 'Player'}>
            {player ? (
                <div className={styles.body}>
                    <div className={styles.identity}>
                        <PlayerRowContent locks={locks} name={player.name} nbaId={player.nbaId} team={player.team} positions={player.positions}
                            birthdate={player.birthdate} yearsExp={player.yearsExp} careerGames={player.careerGames} injuryStatus={player.injuryStatus} onTaxi={player.onTaxi}
                            stats={`${line}${status ? ` · ${status}` : ''}`} />
                    </div>
                    <div className={styles.statGrid} aria-busy={averages === 'loading'}>
                        {statCells(avgFpts, stats).map(([label, value]) => (
                            <div key={label} className={styles.statCell}>
                                <span className={cx(styles.statValue, label === 'FP' && styles.statValueStrong)}>{averages === 'ready' ? value : '—'}</span>
                                <span className={styles.statLabel}>{label}</span>
                            </div>
                        ))}
                    </div>
                    {averages === 'failed' && onRetryAverages ? <ErrorBanner message="Failed to load player averages. Tap to retry." onRetry={onRetryAverages} /> : null}

                    <div className={styles.actions}>
                        {actions.map((action, index) => {
                            const disabled = action.disabled || locks.length > 0 && action.key !== 'page'
                            return <LockedActionExplanation key={action.key} locks={action.key === 'page' ? [] : locks} label={action.label}>
                            <button
                                type="button"
                                onClick={action.onClick}
                                disabled={disabled}
                                aria-label={action['aria-label'] ?? action.label}
                                className={cx(styles.action, disabled && styles.actionDisabled, index < actions.length - 1 && styles.actionDivider)}
                            >
                                <MaterialIcons
                                    name={action.icon}
                                    size={controlSize.icon.md}
                                    color={action.tone === 'danger' ? colors.dangerDark : colors.textSecondary}
                                />
                                <span className={cx(styles.actionLabel, action.tone === 'danger' && styles.actionLabelDanger)}>
                                    {action.label}
                                </span>
                                <MaterialIcons name="chevron-right" size={controlSize.icon.md} color={colors.textPlaceholder} />
                            </button></LockedActionExplanation>
                        })}
                    </div>
                </div>
            ) : null}
        </Sheet>
    )
}
