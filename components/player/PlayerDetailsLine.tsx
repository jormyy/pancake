import { StyleSheet, Text } from 'react-native'
import { TeamLogo } from '@/components/TeamLogo'
import { colors, componentTokens } from '@/constants/tokens'

export function PlayerDetailsLine({ team, positions, jersey, age }: { team?: string | null; positions: readonly string[]; jersey?: string | null; age?: string | null }) {
    const details = [team, positions.join(', '), jersey ? `#${jersey}` : null, age ? `Age: ${age}` : null].filter(Boolean).join(' · ')
    return <>
        {team ? <TeamLogo key={team} team={team} size={styles.details.lineHeight} fallback={false} /> : null}
        {details ? <Text style={styles.details} numberOfLines={1}>{details}</Text> : null}
    </>
}

const styles = StyleSheet.create({
    details: { ...componentTokens.playerRow.metadata, color: colors.textSecondary, flexShrink: 1, minWidth: 0 },
})
