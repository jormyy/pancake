import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { PendingMutationBadge } from '@/components/PendingMutationBadge'
import { Badge } from '@/components/ui/Badge'
import { StatCell } from '@/components/ui/StatCell'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { View, Text, StyleSheet, Pressable, type StyleProp, type TextStyle, type ViewStyle } from 'react-native'
import { memo } from 'react'
import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import { claimProcessWeekdayLabel } from '@/lib/waivers'
import { PlayerRow, getEligiblePositions } from '@/lib/players'
import { formatAvgPoints, formatStat } from '@/lib/format'
import { OwnedEntry } from '@/lib/roster'
import { colors, componentTokens, controlSize, fontWeight, radii, spacing, table, textStyles, typeScale } from '@/constants/tokens'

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
    showCompactStats = true,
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
    showCompactStats?: boolean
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
    const compactStats = stats.filter(stat => stat.label !== 'FP' && stat.label !== 'MIN').slice(0, 7)
    const denseProjectionRow = statMode === 'projection' && !showStats

    const statusBadge = currentMemberId && (!isFA || showStats) ? (
        <Badge size="ownership" variant="solid"
            color={showStats ? colors.transparent : isMe ? colors.successLight : isWaiver ? colors.infoLight : colors.bgMuted}
            textColor={isMe ? colors.successDark : isWaiver ? colors.infoDark : colors.textMuted}
            style={variantStyle(badgeStyles, showStats ? 'wide' : 'narrow', () => showStats ? styles.statusBadge : [styles.statusBadge, styles.statusBadgeNarrow])}
            label={isMe ? 'Mine' : isOther ? owned!.teamName : isWaiver ? `W · ${claimProcessWeekdayLabel(waiverClearsAt, new Date(), timezone)}` : 'FA'}
        />
    ) : null

    const draftAge = item.draft_age && (
        <Text style={[styles.playerMeta, styles.playerMetaScore]}>{`Drafted at ${item.draft_age.years}y ${item.draft_age.days}d`}</Text>
    )
    const summary = showStats ? <View style={styles.statsGrid}>
        {stats.map(stat => <StatCell key={stat.label} value={statMode !== 'window' && (stat.label === 'FP' || stat.label === 'MIN') ? stat.value ?? 0 : stat.value} highlight={stat.highlight} integer={stat.integer} />)}
    </View> : <View style={styles.playerMetaRow}>
        {draftAge ?? <Text style={styles.playerMeta}>
            <Text style={[styles.playerMetaScore, item.playing_now && styles.liveLabel]}>
                {formatAvgPoints(statMode === 'window' ? stats[0]?.value : stats[0]?.value ?? 0)} {item.playing_now ? 'LIVE' : 'FP'}
            </Text>
            {` · ${formatStat(stats.find(stat => stat.label === 'MIN')?.value ?? (statMode === 'window' ? null : 0))} mins`}
            {statMode === 'window' && item.games_played === 0 ? ' · No games' : null}
            {denseProjectionRow && projectionGame ? ` · ${projectionGame}` : null}
            {showCompactStats ? compactStats.map(stat => ` · ${stat.label} ${stat.integer ? fmtInt(stat.value) : formatStat(stat.value)}`).join('') : null}
        </Text>}
        {statusBadge}
    </View>

    const content = (
        <>
            <Pressable
                style={variantStyle(cardStyles, `${showStats ? 1 : 0}${denseProjectionRow ? 1 : 0}`, () => [styles.playerCard, !showStats && styles.playerCardNarrow, denseProjectionRow && styles.playerCardDense])}
                onPress={() => onPress(item)}
                onTouchStart={onPrepare ? () => onPrepare(item) : undefined}
                accessibilityRole="button"
                accessibilityLabel={`Open ${item.display_name}`}
            >
                <PendingMutationBadge rowId={item.id} />
                <PlayerRowContent showTags compact={!showStats} name={item.display_name} nbaId={item.nba_id} team={item.nba_team} positions={getEligiblePositions(item)}
                    age={item.age} birthdate={item.birthdate} yearsExp={item.years_exp} careerGames={item.career_regular_season_games} injuryStatus={item.injury_status} onTaxi={owned?.isOnTaxi} metadata={showStats ? <>{draftAge}{statusBadge}</> : undefined} stats={summary} />

            </Pressable>
            {onToggleSave ? (
                <View style={styles.saveCol}>
                    <MotionPressable
                        style={styles.saveTarget}
                        onPress={() => onToggleSave(item)}
                        disabled={saveDisabled}
                        accessibilityRole="button"
                        accessibilityLabel={saved ? `Remove ${item.display_name} from saved list` : `Save ${item.display_name} to saved list`}
                        accessibilityState={{ selected: saved, disabled: saveDisabled }}
                    >
                        <View style={variantStyle(saveButtonStyles, `${saved ? 1 : 0}`, () => [styles.saveBtn, saved && styles.saveBtnActive])}>
                            <MaterialIcons
                                name={saved ? 'bookmark' : 'bookmark-border'}
                                size={18}
                                color={saved ? colors.primaryDark : colors.textSecondary}
                            />
                        </View>
                    </MotionPressable>
                </View>
            ) : null}
            <View style={styles.addCol}>
                {canAdd ? (
                    <MotionPressable
                        style={styles.addTarget}
                        onPress={() => onAdd(item)}
                        disabled={isAdding || addDisabled}
                        accessibilityRole="button"
                        accessibilityLabel={`${claimPending ? 'View claim for' : 'Claim'} ${item.display_name}`}
                        {...blockedActionProps(blockedReason, isAdding || addDisabled)}
                    >
                        <View style={variantStyle(addButtonStyles, `${isWaiver ? 1 : 0}${blockedReason ? 1 : 0}`, () => [styles.addBtn, isWaiver && styles.addBtnWaiver, blockedReason ? styles.addBtnBlocked : null])}>
                            <Text
                                numberOfLines={1}
                                style={variantStyle(addLabelStyles, `${isWaiver ? 1 : 0}${blockedReason ? 1 : 0}`, () => [styles.addBtnText, isWaiver && styles.addBtnTextWaiver, blockedReason ? styles.addBtnTextBlocked : null])}
                            >
                                {claimPending ? 'View' : isWaiver ? 'Claim' : 'Add'}
                            </Text>
                        </View>
                    </MotionPressable>
                ) : null}
            </View>
        </>
    )

    return animate ? (
        <MotionView style={styles.playerRow} preset="rise">
            {content}
        </MotionView>
    ) : (
        <View style={styles.playerRow}>
            {content}
        </View>
    )
}

export const PlayerSearchItem = memo(PlayerSearchItemImpl)

function fmtInt(value: number | null | undefined): string {
    return value == null ? '—' : String(Math.round(value))
}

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

const ADD_COL_W = componentTokens.playerRow.actionWidth

const cardStyles = new Map<string, StyleProp<ViewStyle>>()
const saveButtonStyles = new Map<string, StyleProp<ViewStyle>>()
const addButtonStyles = new Map<string, StyleProp<ViewStyle>>()
const addLabelStyles = new Map<string, StyleProp<TextStyle>>()
const badgeStyles = new Map<string, StyleProp<ViewStyle>>()

function variantStyle<T>(cache: Map<string, StyleProp<T>>, key: string, build: () => StyleProp<T>): StyleProp<T> {
    let style = cache.get(key)
    if (!style) {
        style = build()
        cache.set(key, style)
    }
    return style
}

const styles = StyleSheet.create({
    playerRow: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: spacing.sm,
        minHeight: componentTokens.playerRow.standard.minHeight,
        borderBottomWidth: 1,
        borderBottomColor: colors.separator,
    },
    saveCol: { width: ADD_COL_W, alignItems: 'center', flexShrink: 0 },
    saveTarget: { width: ADD_COL_W, height: controlSize.minTouch, alignItems: 'center', justifyContent: 'center' },
    saveBtn: {
        width: spacing['3xl'] + spacing.md,
        height: spacing['3xl'] + spacing.md,
        borderRadius: radii.md,
        borderCurve: 'continuous' as const,
        backgroundColor: colors.transparent,
        borderWidth: 1,
        borderColor: colors.borderLight,
        alignItems: 'center',
        justifyContent: 'center',
    },
    saveBtnActive: { backgroundColor: colors.primaryLight, borderColor: colors.primaryBorder },
    addCol: { width: ADD_COL_W, alignItems: 'center', flexShrink: 0 },
    addTarget: { width: ADD_COL_W, height: controlSize.minTouch, alignItems: 'center', justifyContent: 'center' },
    addBtn: {
        width: ADD_COL_W,
        minHeight: spacing['3xl'] + spacing.md,
        borderRadius: radii.md,
        borderCurve: 'continuous' as const,
        backgroundColor: colors.primaryLight,
        borderWidth: 1,
        borderColor: colors.primaryBorder,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: spacing.xxs,
    },
    addBtnWaiver: { backgroundColor: colors.infoLight, borderColor: colors.info, borderWidth: 1 },
    addBtnBlocked: { backgroundColor: colors.bgMuted, borderColor: colors.borderLight },
    addBtnText: { ...typeScale.caption, fontWeight: fontWeight.extrabold, color: colors.primaryDark },
    addBtnTextWaiver: { color: colors.infoDark },
    addBtnTextBlocked: { color: colors.textPlaceholder },
    playerCard: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        paddingRight: spacing.lg,
        paddingVertical: componentTokens.playerRow.standard.paddingVertical,
        paddingLeft: spacing.sm,
        gap: spacing.md,
    },
    playerCardNarrow: { paddingRight: spacing.xs, paddingVertical: componentTokens.playerRow.compact.paddingVertical, minHeight: controlSize.minTouch },
    playerCardDense: { paddingVertical: spacing.xs, paddingRight: spacing.xs, gap: spacing.md },
    playerMetaScore: { fontWeight: fontWeight.bold, color: colors.primaryDark },
    playerMetaRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minWidth: 0 },
    playerMeta: { ...textStyles.meta, flex: 1, minWidth: 0, fontVariant: ['tabular-nums'] },
    liveLabel: { color: colors.success, fontWeight: fontWeight.bold },
    statsGrid: {
        alignSelf: 'flex-end',
        width: componentTokens.playerRow.statCount * table.statColWidth,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        flexShrink: 0,
    },
    statusBadge: { width: componentTokens.badge.ownership.width },
    statusBadgeNarrow: { width: 'auto', paddingHorizontal: spacing.xs, maxWidth: componentTokens.badge.ownership.maxCompactWidth },
})
