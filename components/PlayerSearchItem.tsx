import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { PendingMutationBadge } from '@/components/PendingMutationBadge'
import { Badge } from '@/components/ui/Badge'
import { StatCell } from '@/components/ui/StatCell'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { memo } from 'react'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { claimProcessWeekdayLabel } from '@/lib/waivers'
import { PlayerRow, getEligiblePositions } from '@/lib/players'
import { formatAvgPoints, formatStat } from '@/lib/format'
import { OwnedEntry } from '@/lib/roster'
import { colors, componentTokens, spacing, table } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './PlayerSearchItem.module.css'

import { MotionPressable, MotionView } from '@/components/Motion'
import { blockedActionProps } from '@/lib/a11y'
import {
    formatProjectionGame,
} from '@/lib/projections'

function PlayerSearchItemImpl({
    item,
    currentMemberId,
    ownedMap,
    waiverIds,
    waiverClearsAt = null,
    claimPending = false,
    isAdding,
    addDisabled = false,
    showStats = false,
    statMode = 'season',
    animate = true,
    addBlockedReason = null,
    saved = false,
    saveDisabled = false,
    onToggleSave,
    onAdd,
    onPress,
    onPrepare,
}: {
    item: PlayerRow
    currentMemberId: string | undefined
    ownedMap: Map<string, OwnedEntry>
    waiverIds: Set<string>
    waiverClearsAt?: string | null
    claimPending?: boolean
    isAdding: boolean
    addDisabled?: boolean
    showStats?: boolean
    statMode?: 'season' | 'projection' | 'window'
    animate?: boolean

    addBlockedReason?: string | null
    saved?: boolean
    saveDisabled?: boolean
    onToggleSave?: (player: PlayerRow) => void
    onAdd: (player: PlayerRow) => void
    onPress: (player: PlayerRow) => void
    onPrepare?: (player: PlayerRow) => void
}) {
    const timezone = useLeagueTimezone()
    const owned = ownedMap.get(item.id)
    const isMe = owned?.memberId === currentMemberId
    const isOther = owned && !isMe
    const isWaiver = !owned && waiverIds.has(item.id)
    const isFA = !owned && !isWaiver
    const canAdd = currentMemberId && (isFA || isWaiver)
    const blockedReason = isWaiver ? null : addBlockedReason
    const projectionGame = formatProjectionGame({
        projection_date: item.projection_date ?? null,
        next_game_date: item.projection_date ?? null,
        next_game_opponent: item.projection_opponent ?? null,
    })
    const stats = playerStats(item, statMode)
    const denseProjectionRow = statMode === 'projection' && !showStats

    const statusBadge = currentMemberId && (!isFA || showStats) ? (
        <Badge size="ownership" variant="solid"
            color={showStats ? colors.transparent : isMe ? colors.successLight : isWaiver ? colors.infoLight : colors.bgMuted}
            textColor={isMe ? colors.successDark : isWaiver ? colors.infoDark : colors.textMuted}
            style={showStats ? BADGE_WIDE : BADGE_NARROW}
            label={isMe ? 'Mine' : isOther ? owned!.teamName : isWaiver ? `W · ${claimProcessWeekdayLabel(waiverClearsAt, new Date(), timezone)}` : 'FA'}
        />
    ) : null

    const summary = showStats ? <div className={styles.statsGrid} style={STATS_GRID}>
        {stats.map(stat => <StatCell key={stat.label} testID={`player-stat-${stat.label}`}
            value={statMode !== 'window' && (stat.label === 'FP' || stat.label === 'MIN') ? stat.value ?? 0 : stat.value}
            highlight={stat.highlight} integer={stat.integer} />)}
    </div> : <div className={styles.playerMetaRow}>
        <span className={styles.playerMeta}>
            <span className={cx(styles.playerMetaScore, item.playing_now && styles.liveLabel)}>
                {formatAvgPoints(statMode === 'window' ? stats[0]?.value : stats[0]?.value ?? 0)} {item.playing_now ? 'LIVE' : 'FP'}
            </span>
            {` · ${formatStat(stats.find(stat => stat.label === 'MIN')?.value ?? (statMode === 'window' ? null : 0))} mins`}
            {statMode === 'window' && item.games_played === 0 ? ' · No games' : null}
            {denseProjectionRow && projectionGame ? ` · ${projectionGame}` : null}
        </span>
        {statusBadge}
    </div>

    const content = (
        <>
            <button
                type="button"
                className={cx(styles.playerCard, !showStats && styles.playerCardNarrow, denseProjectionRow && styles.playerCardDense)}
                onClick={() => onPress(item)}
                onTouchStart={onPrepare ? () => onPrepare(item) : undefined}
                aria-label={`Open ${item.display_name}`}
            >
                <PendingMutationBadge rowId={item.id} />
                <PlayerRowContent showTags variant={showStats ? 'table' : 'compact'} name={item.display_name} nbaId={item.nba_id} team={item.nba_team} positions={getEligiblePositions(item)}
                    age={item.age} birthdate={item.birthdate} yearsExp={item.years_exp} careerGames={item.career_regular_season_games} injuryStatus={item.injury_status} onTaxi={owned?.isOnTaxi} metadata={showStats ? statusBadge : undefined} stats={summary} />

            </button>
            {onToggleSave ? (
                <div className={styles.actionCol}>
                    <MotionPressable
                        className={styles.actionTarget}
                        onPress={() => onToggleSave(item)}
                        disabled={saveDisabled}
                        accessibilityLabel={saved ? `Remove ${item.display_name} from saved list` : `Save ${item.display_name} to saved list`}
                        accessibilityState={{ selected: saved, disabled: saveDisabled }}
                    >
                        <div className={cx(styles.saveBtn, saved && styles.saveBtnActive)}>
                            <MaterialIcons
                                name={saved ? 'bookmark' : 'bookmark-border'}
                                size={18}
                                color={saved ? colors.primaryDark : colors.textSecondary}
                            />
                        </div>
                    </MotionPressable>
                </div>
            ) : null}
            <div className={styles.actionCol}>
                {canAdd ? (
                    <MotionPressable
                        className={styles.actionTarget}
                        onPress={() => onAdd(item)}
                        disabled={isAdding || addDisabled}
                        accessibilityLabel={`${claimPending ? 'View claim for' : 'Claim'} ${item.display_name}`}
                        {...blockedActionProps(blockedReason, isAdding || addDisabled)}
                    >
                        <div className={cx(styles.addBtn, isWaiver && styles.addBtnWaiver, blockedReason ? styles.addBtnBlocked : null)}>
                            <span className={cx(styles.addBtnText, isWaiver && styles.addBtnTextWaiver, blockedReason ? styles.addBtnTextBlocked : null)}>
                                {claimPending ? 'View' : isWaiver ? 'Claim' : 'Add'}
                            </span>
                        </div>
                    </MotionPressable>
                ) : null}
            </div>
        </>
    )

    return animate ? (
        <MotionView className={styles.playerRow} preset="rise">
            {content}
        </MotionView>
    ) : (
        <div className={styles.playerRow}>
            {content}
        </div>
    )
}

export const PlayerSearchItem = memo(PlayerSearchItemImpl)

function playerStats(item: PlayerRow, statMode: 'season' | 'projection' | 'window') {
    if (statMode === 'projection') {
        return [
            { label: 'FP', value: item.projection_fantasy_points, highlight: true },
            { label: 'MIN', value: item.projection_minutes },
            { label: 'PTS', value: item.projection_points },
            { label: 'REB', value: item.projection_rebounds },
            { label: 'AST', value: item.projection_assists },
            { label: 'STL', value: item.projection_steals },
            { label: 'BLK', value: item.projection_blocks },
            { label: '3PM', value: item.projection_three_pointers_made },
            { label: 'TO', value: item.projection_turnovers },
            { label: 'GP', value: item.projection_games_played, integer: true },
        ]
    }

    return [

        { label: 'FP', value: item.avg_fantasy_points, highlight: true },
        { label: 'MIN', value: item.avg_minutes_played },
        { label: 'PTS', value: item.avg_points },
        { label: 'REB', value: item.avg_rebounds },
        { label: 'AST', value: item.avg_assists },
        { label: 'STL', value: item.avg_steals },
        { label: 'BLK', value: item.avg_blocks },
        { label: '3PM', value: item.avg_three_pointers_made },
        { label: 'TO', value: item.avg_turnovers },
        { label: 'GP', value: item.games_played, integer: true },
    ]
}

/** The ownership badge's width: fixed in the stats table, fitted to its label in the compact row. */
const BADGE_WIDE = { width: componentTokens.badge.ownership.width }
const BADGE_NARROW = { width: 'auto', paddingHorizontal: spacing.xs, maxWidth: componentTokens.badge.ownership.maxCompactWidth } as const
const STATS_GRID = { width: componentTokens.playerRow.statCount * table.statColWidth }
