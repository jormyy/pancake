import { memo, useContext } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import { isTaxiEligible } from '@pancake/core'
import { PlayerEligibilityContext } from '@/contexts/player-eligibility-context'
import { colors, componentTokens, spacing, textStyles } from '@/constants/tokens'

export const PlayerEligibilityTags = memo(function PlayerEligibilityTags({ yearsExp, careerGames, onTaxi = false, separated = false }: { yearsExp?: number | null; careerGames?: number | null; onTaxi?: boolean; separated?: boolean }) {
    const taxiSlots = useContext(PlayerEligibilityContext)
    const eligible = isTaxiEligible(yearsExp ?? null, careerGames ?? null)
    if (!(taxiSlots > 0 && (eligible || onTaxi))) return null
    const description = `${eligible ? 'Taxi eligible' : careerGames == null ? 'On taxi, eligibility unknown' : 'On taxi, no longer eligible'}, ${careerGames == null ? 'career games unknown' : `${careerGames} career regular-season games`}`
    const warning = onTaxi && !eligible && careerGames != null
    const foreground = warning ? colors.warningDark : colors.infoDark
    return <View style={styles.tag} accessible accessibilityLabel={description} testID="player-eligibility-tags">
        {separated ? <Text style={styles.separator}>·</Text> : null}
        <MaterialIcons name="local-taxi" size={styles.label.lineHeight} color={foreground} />
        <Text style={warning ? LABEL_WARNING : LABEL_INFO}>{careerGames ?? '—'}</Text>
    </View>
})

const styles = StyleSheet.create({
    tag: { flexDirection: 'row', alignItems: 'center', gap: spacing.xxs, flexShrink: 0 },
    separator: { ...textStyles.stat, marginRight: spacing.xxs },
    label: { ...componentTokens.badge.label, fontVariant: ['tabular-nums'] },
})

const LABEL_WARNING = [styles.label, { color: colors.warningDark }]
const LABEL_INFO = [styles.label, { color: colors.infoDark }]
