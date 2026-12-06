import { Pressable, StyleSheet, Text, View } from 'react-native'
import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import { colors, controlSize, fontWeight, radii, spacing, typeScale } from '@/constants/tokens'

type Props = {
    message?: string
    onRetry: () => void
}

export function ErrorBanner({ message = 'Failed to load. Tap to retry.', onRetry }: Props) {
    return (
        <Pressable
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.banner,
                hovered && styles.bannerHovered,
                pressed && styles.bannerPressed,
            ]}
            onPress={onRetry}
            accessibilityRole="button"
            accessibilityLabel={message}
            accessibilityLiveRegion="polite"
        >
            <MaterialIcons name="error-outline" size={18} color={colors.dangerDark} />
            <Text style={styles.text}>{message}</Text>
            <View style={styles.retryPill}>
                <Text style={styles.retryText}>Retry</Text>
            </View>
        </Pressable>
    )
}

const styles = StyleSheet.create({
    banner: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        backgroundColor: colors.dangerLight,
        borderWidth: 1,
        borderColor: colors.dangerBorder,
        borderRadius: radii.lg,
        borderCurve: 'continuous',
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.md,
        marginVertical: spacing.sm,
        minHeight: controlSize.minTouch,
    },
    bannerHovered: { opacity: 0.94 },
    bannerPressed: { opacity: 0.85 },
    text: {
        flex: 1,
        ...typeScale.small,
        fontWeight: fontWeight.semibold,
        color: colors.dangerDark,
    },
    retryPill: {
        backgroundColor: colors.bgCard,
        borderWidth: 1,
        borderColor: colors.dangerBorder,
        borderRadius: radii.full,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.xs,
    },
    retryText: {
        ...typeScale.caption,
        fontWeight: fontWeight.bold,
        color: colors.dangerDark,
    },
})
