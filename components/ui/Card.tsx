import { type ReactNode } from 'react'
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { colors, elevation, motion, radii, spacing, type ElevationLevel } from '@/constants/tokens'

type CardSurface = 'card' | 'screen' | 'muted' | 'subtle'

type Props = {
    children: ReactNode
    surface?: CardSurface
    elevated?: ElevationLevel
    bordered?: boolean
    padding?: keyof typeof spacing | number
    radius?: keyof typeof radii
    onPress?: () => void
    style?: StyleProp<ViewStyle>
    accessibilityLabel?: string
}

const SURFACE_BG: Record<CardSurface, string> = {
    card: colors.bgCard,
    screen: colors.bgScreen,
    muted: colors.bgMuted,
    subtle: colors.bgSubtle,
}

type PressableState = { hovered?: boolean; pressed?: boolean }

const BASE_STYLE_CACHE = new Map<string, StyleProp<ViewStyle>>()

function cachedCardBase(surface: CardSurface, elevated: ElevationLevel, bordered: boolean, pad: number, radius: keyof typeof radii): StyleProp<ViewStyle> {
    const key = `${surface}:${elevated}:${bordered ? 1 : 0}:${pad}:${radius}`
    let cached = BASE_STYLE_CACHE.get(key)
    if (!cached) {
        const dynamic: ViewStyle = {
            backgroundColor: SURFACE_BG[surface],
            borderWidth: bordered ? 1 : 0,
            borderRadius: radii[radius],
            padding: pad,
        }
        cached = elevated !== 'none' ? [styles.base, dynamic, elevation(elevated) as ViewStyle] : [styles.base, dynamic]
        BASE_STYLE_CACHE.set(key, cached)
    }
    return cached
}

export function Card({
    children,
    surface = 'card',
    elevated = 'sm',
    bordered = true,
    padding = 'xl',
    radius = 'xl',
    onPress,
    style,
    accessibilityLabel,
}: Props) {
    const pad = typeof padding === 'number' ? padding : spacing[padding]
    const cached = cachedCardBase(surface, elevated, bordered, pad, radius)
    const base: StyleProp<ViewStyle> = style ? [cached, style] : cached

    if (onPress) {
        return (
            <Pressable
                onPress={onPress}
                accessibilityRole="button"
                accessibilityLabel={accessibilityLabel}
                style={({ hovered, pressed }: PressableState) => [
                    base,
                    hovered && styles.hover,
                    pressed && styles.pressed,
                ]}
            >
                {children}
            </Pressable>
        )
    }

    return <View style={base}>{children}</View>
}

const styles = StyleSheet.create({
    base: {
        borderColor: colors.borderLight,
        borderCurve: 'continuous',
    },
    hover: { borderColor: colors.border },
    pressed: { opacity: motion.pressedOpacity },
})
