import { useContext } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import { isTaxiEligible } from '@pancake/core'
import { PlayerEligibilityContext } from '@/contexts/player-eligibility-context'
import { colors, componentTokens, spacing, textStyles } from '@/constants/tokens'

// A taxi icon and the career games count, with no background. Purple matches the taxi Activate button;
// amber marks a taxi player who is no longer eligible. `separated` puts a " · " before it, after other stats.
export function PlayerEligibilityTags({ yearsExp, careerGames, onTaxi = false, separated = false }: { yearsExp?: number | null; careerGames?: number | null; onTaxi?: boolean; separated?: boolean }) {
    const taxiSlots = useContext(PlayerEligibilityContext)
    const eligible = isTaxiEligible(yearsExp ?? null, careerGames ?? null)
    // Rookies are always taxi eligible, so their R tag (shown by the player row) already says so and the taxi tag is left off.
    const rookie = yearsExp === 0
    if (!(taxiSlots > 0 && !rookie && (eligible || onTaxi))) return null
    const description = `${eligible ? 'Taxi eligible' : careerGames == null ? 'On taxi, eligibility unknown' : 'On taxi, no longer eligible'}, ${careerGames == null ? 'career games unknown' : `${careerGames} career regular-season games`}`
    const warning = onTaxi && !eligible && careerGames != null
    const foreground = warning ? colors.warningDark : colors.infoDark
    return <View style={styles.tag} accessible accessibilityLabel={description} testID="player-eligibility-tags">
        {separated ? <Text style={styles.separator}>·</Text> : null}
        <MaterialIcons name="local-taxi" size={styles.label.lineHeight} color={foreground} />
        <Text style={[styles.label, { color: foreground }]}>{careerGames ?? '—'}</Text>
    </View>
}

const styles = StyleSheet.create({
    tag: { flexDirection: 'row', alignItems: 'center', gap: spacing.xxs, flexShrink: 0 },
    separator: { ...textStyles.stat, marginRight: spacing.xxs },
    label: { ...componentTokens.badge.label, fontVariant: ['tabular-nums'] },
})
