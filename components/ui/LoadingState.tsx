import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { colors, layout, radii, spacing } from '@/constants/tokens'

export function LoadingState({ style }: { style?: StyleProp<ViewStyle> }) {
    return (
        <View style={[styles.wrap, style]} aria-busy accessibilityState={{ busy: true }}>
            <View style={styles.card}>
                <View style={[styles.bar, styles.barWide]} />
                <View style={[styles.bar, styles.barMid]} />
                <View style={[styles.bar, styles.barShort]} />
            </View>
            <View style={styles.card}>
                <View style={[styles.bar, styles.barFull]} />
                <View style={[styles.bar, styles.barMid]} />
            </View>
        </View>
    )
}

const styles = StyleSheet.create({
    wrap: {
        flex: 1,
        minHeight: layout.loadingMinHeight,
        alignSelf: 'stretch',
        gap: spacing.lg,
        paddingVertical: spacing.md,
    },
    card: {
        backgroundColor: colors.bgCard,
        borderWidth: 1,
        borderColor: colors.borderLight,
        borderRadius: radii.lg,
        borderCurve: 'continuous',
        padding: spacing.xl,
        gap: spacing.md,
    },
    bar: {
        height: 12,
        borderRadius: radii.sm,
        backgroundColor: colors.bgSubtle,
    },
    barFull: { width: '92%' },
    barWide: { width: '68%' },
    barMid: { width: '52%' },
    barShort: { width: '36%' },
})
