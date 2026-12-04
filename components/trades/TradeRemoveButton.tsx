import { Pressable, StyleSheet, Text } from 'react-native'
import { colors, controlSize, fontWeight, radii, spacing, typeScale } from '@/constants/tokens'

// "Remove" for a team or asset in the trade builder.
export function TradeRemoveButton({ label, testID, onPress }: { label: string; testID: string; onPress: () => void }) {
    return (
        <Pressable
            style={styles.button}
            onPress={onPress}
            accessibilityRole="button"
            accessibilityLabel={`Remove ${label} from trade`}
            testID={testID}
            id={testID}
        >
            <Text style={styles.text} numberOfLines={1}>Remove</Text>
        </Pressable>
    )
}

const styles = StyleSheet.create({
    button: {
        flexShrink: 0,
        width: controlSize.minTouch + spacing['2xl'],
        minHeight: controlSize.minTouch,
        paddingHorizontal: spacing.sm,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: radii.md,
        borderWidth: 1,
        borderColor: colors.borderLight,
    },
    text: { ...typeScale.small, fontWeight: fontWeight.semibold, color: colors.textSecondary },
})
