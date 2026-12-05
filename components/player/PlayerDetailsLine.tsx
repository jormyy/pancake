import { memo } from 'react'
import { StyleSheet, Text } from 'react-native'
import { TeamLogo } from '@/components/TeamLogo'
import { colors, componentTokens } from '@/constants/tokens'

export const PlayerDetailsLine = memo(function PlayerDetailsLine({ team, positions, jersey, age }: { team?: string | null; positions: readonly string[]; jersey?: string | null; age?: string | null }) {
    let details = team ?? ''
    if (positions.length > 0) {
        const pos = positions.length === 1 ? positions[0] : positions.join(', ')
        if (pos) details = details ? `${details} · ${pos}` : pos
    }
    if (jersey) details = details ? `${details} · #${jersey}` : `#${jersey}`
    if (age) details = details ? `${details} · Age: ${age}` : `Age: ${age}`
    return <>
        {team ? <TeamLogo key={team} team={team} size={styles.details.lineHeight} fallback={false} /> : null}
        {details ? <Text style={styles.details} numberOfLines={1}>{details}</Text> : null}
    </>
})

const styles = StyleSheet.create({
    details: { ...componentTokens.playerRow.metadata, color: colors.textSecondary, flexShrink: 1, minWidth: 0 },
})
