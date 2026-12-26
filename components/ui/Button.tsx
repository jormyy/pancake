import { type ComponentProps, type ReactNode, type CSSProperties } from 'react'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { controlSize } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './Button.module.css'

type IconName = ComponentProps<typeof MaterialIcons>['name']
type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'danger' | 'ghost'
type ButtonSize = 'inline' | 'sm' | 'md' | 'lg'

type Props = {
    title?: string
    children?: ReactNode
    onPress?: () => void
    variant?: ButtonVariant
    size?: ButtonSize
    icon?: IconName
    iconRight?: IconName
    loading?: boolean
    disabled?: boolean
    fullWidth?: boolean
    style?: CSSProperties
    labelStyle?: CSSProperties
    accessibilityLabel?: string
    accessibilityHint?: string
    accessibilityState?: { disabled?: boolean; busy?: boolean }
}

const FOREGROUND: Record<ButtonVariant, string> = {
    primary: 'var(--pancake-text-white)',
    danger: 'var(--pancake-on-accent)',
    secondary: 'var(--pancake-text-primary)',
    outline: 'var(--pancake-primary-dark)',
    ghost: 'var(--pancake-text-secondary)',
}

export function Button({
    title,
    children,
    onPress,
    variant = 'primary',
    size = 'md',
    icon,
    iconRight,
    loading = false,
    disabled = false,
    fullWidth = false,
    style,
    labelStyle,
    accessibilityLabel,
    accessibilityHint,
    accessibilityState,
}: Props) {
    const iconSize = controlSize.button[size].icon
    const fg = FOREGROUND[variant]
    const isDisabled = disabled || loading
    const busy = loading || accessibilityState?.busy === true
    const inline = size === 'inline'
    const extra = style
    const keepsSize = !fullWidth && extra?.flex == null && extra?.flexShrink == null && extra?.flexGrow == null
    const surface = cx(styles.surface, styles[variant], styles[size], inline && styles.inlineSurface)
    const content = <>
        {icon ? <MaterialIcons name={icon} size={iconSize} color={fg} /> : null}
        {title ? (
            <span className={cx(styles.label, inline && styles.inlineLabel)} style={{ color: fg, ...labelStyle }}>
                {title}
            </span>
        ) : children}
        {iconRight ? <MaterialIcons name={iconRight} size={iconSize} color={fg} /> : null}
    </>

    return (
        <button
            type="button"
            onClick={onPress}
            disabled={isDisabled}
            aria-label={accessibilityLabel ?? title}
            aria-description={accessibilityHint}
            aria-disabled={isDisabled || accessibilityState?.disabled === true}
            aria-busy={busy}
            className={cx(styles.button, inline ? styles.inlineTarget : surface, keepsSize && styles.keepSize, fullWidth && styles.fullWidth)}
            style={extra}
        >
            {inline ? <div className={surface}>{content}</div> : content}
        </button>
    )
}
