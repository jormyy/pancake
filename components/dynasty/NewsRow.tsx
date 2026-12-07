import { Linking, Pressable, StyleSheet, Text, View } from 'react-native'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { colors, fontWeight, radii, spacing, textStyles, typeScale } from '@/constants/tokens'
import type { DynastyNewsItem } from '@/lib/dynasty'

export function NewsRow({ item, dateLabel, onYourTeam = false }: { item: DynastyNewsItem; dateLabel: string; onYourTeam?: boolean }) {
    const open = () => {
        if (item.url) void Linking.openURL(item.url)
    }

    return (
        <Pressable
            onPress={open}
            disabled={!item.url}
            style={[styles.newsRow, onYourTeam && styles.yourTeam]}
            accessibilityRole={item.url ? 'link' : undefined}
            accessibilityLabel={onYourTeam ? `${item.title}. Your team.` : item.title}
        >
            <View style={styles.newsTopLine}>
                <Text style={styles.newsDate}>{dateLabel}</Text>
                {onYourTeam ? <Text style={styles.yourTeamTag} accessibilityLabel="Your team">Your team</Text> : null}
            </View>
            <Text style={styles.newsTitle}>{item.title}</Text>
            <Text style={styles.newsSummary}>{item.summary}</Text>
            {item.playerName ? (
                <View style={styles.newsPlayerRow}>
                    <PlayerRowContent name={item.playerName} nbaId={item.playerNbaId} team={item.playerTeam} positions={item.playerPosition ? [item.playerPosition] : []} yearsExp={item.playerYearsExp} careerGames={item.playerCareerGames} injuryStatus={item.playerInjuryStatus} />
                </View>
            ) : null}
        </Pressable>
    )
}

const styles = StyleSheet.create({
    newsRow: { paddingVertical: spacing.md, paddingHorizontal: spacing.md, gap: spacing.xs },
    newsTopLine: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.lg },
    newsDate: { ...textStyles.meta, ...typeScale.caption, flexShrink: 0, fontWeight: fontWeight.semibold, color: colors.textMuted },
    newsTitle: { ...textStyles.rowTitle },
    newsSummary: { ...textStyles.body },
    newsPlayerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    yourTeam: { borderLeftWidth: 3, borderLeftColor: colors.primary },
    yourTeamTag: { ...textStyles.meta, borderRadius: radii.full, overflow: 'hidden', paddingHorizontal: spacing.xs, paddingVertical: spacing.xxs, backgroundColor: colors.primaryLight, color: colors.primaryDark, fontWeight: fontWeight.bold },
})
