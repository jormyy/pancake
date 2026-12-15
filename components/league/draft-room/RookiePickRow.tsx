import { StyleSheet, Text, View } from 'react-native'
import type { SnakePick } from '@/lib/rookieDraft'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { colors, componentTokens, fontWeight, spacing, table, textStyles, typeScale } from '@/constants/tokens'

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
        <View
            style={[
                styles.pickRow,
                isMe && styles.pickRowMe,
                isOnClock && styles.pickRowOnClock,
            ]}
        >
            <Text style={[styles.pickNum, isMe && styles.meText]} numberOfLines={1}>
                {item.overallPick}
            </Text>
            <View style={styles.pickTeam}>
                {/* Team names run to 40 characters and the cell is about 83px wide on a phone, so they wrap rather than truncate. */}
                <Text style={[styles.pickTeamName, isMe && styles.meText]}>
                    {item.teamName}
                </Text>
                {viaTeam ? <Text style={styles.pickVia}>via {viaTeam}</Text> : null}
                {swap ? <Text style={[styles.pickSwap, swap.status === 'exercised' && styles.pickSwapUsed]} numberOfLines={1}
                    accessibilityLabel={swap.description}>{swap.label}</Text> : null}
                {item.round > 1 && item.pickInRound === 1 ? (
                    <Text style={styles.pickRoundStart} numberOfLines={1}>Round {item.round}</Text>
                ) : null}
            </View>
            {item.player ? (
                <View style={styles.pickPlayerCell}>
                    <PlayerRowContent name={item.player.displayName} nbaId={item.player.nbaId} team={item.player.nbaTeam} playerId={item.player.id} yearsExp={item.player.yearsExp} careerGames={item.player.careerGames} injuryStatus={item.player.injuryStatus}
                        positions={item.player.position ? [item.player.position] : []} />
                </View>
            ) : isSkipped ? (
                <Text style={styles.pickSkipped} numberOfLines={1}>Skipped</Text>
            ) : (
                <Text style={[styles.pickPlayer, isOnClock && styles.onClockText]} numberOfLines={1}>
                    {isOnClock ? '▶ On the clock' : '—'}
                </Text>
            )}
        </View>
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

export const rookiePickRowStyles = StyleSheet.create({
    pickRow: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: spacing.xl,
        paddingVertical: componentTokens.playerRow.compact.paddingVertical,
        minHeight: table.rowHeight,
        gap: spacing.md,
    },
    pickRowMe: { backgroundColor: colors.primaryLight },
    pickRowOnClock: { backgroundColor: colors.successSurface },
    pickNum: { ...typeScale.small, width: 28, flexShrink: 0, fontWeight: fontWeight.bold, color: colors.textMuted },
    pickTeam: { width: '25%', maxWidth: 140, minWidth: 0, flexShrink: 0, gap: spacing.xxs },
    pickTeamName: { ...typeScale.small, fontWeight: fontWeight.semibold, color: colors.textPrimary },
    pickRoundStart: { ...textStyles.tableHeader },
    pickVia: { ...typeScale.caption, color: colors.textMuted },
    pickSwap: { ...typeScale.caption, fontWeight: fontWeight.semibold, color: colors.textMuted },
    pickSwapUsed: { color: colors.successText },
    pickPlayer: { ...typeScale.small, flex: 1, minWidth: 0, color: colors.textPlaceholder },
    pickSkipped: { ...typeScale.small, flex: 1, minWidth: 0, color: colors.textMuted, fontWeight: fontWeight.semibold },
    pickPlayerCell: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    onClockText: { color: colors.successText, fontWeight: fontWeight.bold },
    meText: { color: colors.primaryDark, fontWeight: fontWeight.bold }
})

const styles = rookiePickRowStyles
