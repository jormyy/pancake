import { type CSSProperties, type ReactNode } from 'react'
import { colors, radii, shadows, spacing, type ElevationLevel } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import styles from './Card.module.css'

type CardSurface = 'card' | 'screen' | 'muted' | 'subtle'

type Props = {
    children: ReactNode
    surface?: CardSurface
    elevated?: ElevationLevel
    bordered?: boolean
    padding?: keyof typeof spacing | number
    radius?: keyof typeof radii
    onPress?: () => void
    /** A React Native style from a caller that has not converted yet. */
    style?: Parameters<typeof domStyle>[0]
    accessibilityLabel?: string
}

const SURFACE_BG: Record<CardSurface, string> = {
    card: colors.bgCard,
    screen: colors.bgScreen,
    muted: colors.bgMuted,
    subtle: colors.bgSubtle,
}

const BASE_STYLE_CACHE = new Map<string, CSSProperties>()

function cachedCardBase(surface: CardSurface, elevated: ElevationLevel, bordered: boolean, pad: number, radius: keyof typeof radii): CSSProperties {
    const key = `${surface}:${elevated}:${bordered ? 1 : 0}:${pad}:${radius}`
    let cached = BASE_STYLE_CACHE.get(key)
    if (!cached) {
        cached = {
            backgroundColor: SURFACE_BG[surface],
            borderWidth: bordered ? 1 : 0,
            borderRadius: radii[radius],
            padding: pad,
            ...(elevated !== 'none' ? { boxShadow: shadows[elevated] } : null),
        }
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
    const extra = domStyle(style)
    const base = extra ? { ...cached, ...extra } : cached

    if (onPress) {
        return (
            <button type="button" onClick={onPress} aria-label={accessibilityLabel} className={cx(styles.card, styles.pressable)} style={base}>
                {children}
            </button>
        )
    }

    return <div className={styles.card} style={base}>{children}</div>
}
