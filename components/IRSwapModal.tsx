import { useMemo } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/Sheet'
import { sheetListStyles } from '@/components/ui/sheetListStyles'
import { spacing, textStyles } from '@/constants/tokens'
import { assetLockReason, readAssetLocks } from '@/lib/locked-assets'
import { isIREligible, type RosterPlayer } from '@/lib/roster'

export function IRSwapModal({
    injuredPlayer,
    irPlayers,
    irSlots,
    saving,
    onSwap,
    onCancel,
}: {
    injuredPlayer: RosterPlayer | null
    irPlayers: RosterPlayer[]
    irSlots: number
    saving: boolean
    onSwap: (irRosterPlayerId: string) => void
    onCancel: () => void
}) {
    const sortedIR = useMemo(() => [...irPlayers].sort((a, b) => {
        const aEligible = isIREligible(a.players.injury_status) ? 1 : 0
        const bEligible = isIREligible(b.players.injury_status) ? 1 : 0
        if (aEligible !== bEligible) return aEligible - bEligible
        return a.players.display_name.localeCompare(b.players.display_name)
    }), [irPlayers])

    if (!injuredPlayer) return null

    const injuredName = injuredPlayer.players.display_name

    return (
        <Sheet visible onClose={onCancel} title="Swap with an IR player">
            <Text style={styles.sub}>
                {`IR is full (${irPlayers.length}/${irSlots}). Choose who to activate while moving ${injuredName} to IR.`}
            </Text>
            <View style={sheetListStyles.list}>
                {sortedIR.map((player) => {
                    const p = player.players
                    const locks = readAssetLocks(player)
                    const disabled = saving || locks.length > 0
                    const positions = p.eligible_positions?.length
                        ? p.eligible_positions
                        : p.position
                            ? [p.position]
                            : []
                    return (
                        <View key={player.id} style={sheetListStyles.row}>
                            <PlayerRowContent
                                locks={locks}
                                name={p.display_name}
                                nbaId={p.nba_id}
                                team={p.nba_team}
                                positions={positions}
                                playerId={p.id}
                                yearsExp={p.years_exp}
                                careerGames={p.career_regular_season_games}
                                injuryStatus={p.injury_status}
                            />
                            <Button
                                title="Swap"
                                size="sm"
                                variant="primary"
                                onPress={() => onSwap(player.id)}
                                disabled={disabled}
                                accessibilityLabel={`Swap ${p.display_name} with ${injuredName}`}
                                accessibilityHint={assetLockReason(locks)}
                            />
                        </View>
                    )
                })}
            </View>
            <Button title="Cancel" variant="ghost" onPress={onCancel} disabled={saving} fullWidth style={styles.cancel} />
        </Sheet>
    )
}

const styles = StyleSheet.create({
    sub: { ...textStyles.body, marginBottom: spacing.md },
    cancel: { marginTop: spacing.md },
})
