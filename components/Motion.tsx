import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import styles from './Motion.module.css'

type NativeStyle = Parameters<typeof domStyle>[0]

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

export function useReducedMotion() {
    const [reduced, setReduced] = useState(() =>
        typeof window !== 'undefined' && !!window.matchMedia?.(REDUCED_MOTION).matches)
    useEffect(() => {
        const query = typeof window !== 'undefined' ? window.matchMedia?.(REDUCED_MOTION) : undefined
        if (!query) return
        const update = () => setReduced(query.matches)
        update()
        query.addEventListener('change', update)
        return () => query.removeEventListener('change', update)
    }, [])
    return reduced
}

type MotionPreset = 'fade' | 'rise' | 'pop' | 'slide-left' | 'slide-right'

type MotionViewProps = {
    children: ReactNode
    delay?: number
    preset?: MotionPreset
    /** A React Native style from a caller that has not converted yet. */
    style?: NativeStyle
    className?: string
}

export function MotionView({
    children,
    style,
    className,
}: MotionViewProps) {
    return <div className={cx(styles.view, className)} style={domStyle(style)}>{children}</div>
}

type AccessibilityState = { disabled?: boolean; selected?: boolean; checked?: boolean | 'mixed'; expanded?: boolean; busy?: boolean }

type MotionPressableProps = {
    children: ReactNode
    onPress?: (event: MouseEvent<HTMLButtonElement>) => void
    onLongPress?: () => void
    /** react-native-web's default hold before a long press. */
    delayLongPress?: number
    disabled?: boolean
    disabledOpacity?: number
    /** A React Native style from a caller that has not converted yet. */
    style?: NativeStyle
    className?: string
    accessibilityRole?: string
    role?: string
    accessibilityLabel?: string
    accessibilityHint?: string
    accessibilityState?: AccessibilityState
    'aria-checked'?: boolean | 'mixed'
    'aria-current'?: 'date' | 'page' | 'step' | boolean
    testID?: string
    id?: string
}

/** A pressable surface: a native button that dims while pressed and when disabled, like the Pressable it replaces. */
export function MotionPressable({
    children,
    onPress,
    onLongPress,
    delayLongPress = 500,
    disabled,
    disabledOpacity = 0.58,
    style,
    className,
    accessibilityRole,
    role,
    accessibilityLabel,
    accessibilityHint,
    accessibilityState,
    'aria-checked': ariaChecked,
    'aria-current': ariaCurrent,
    testID,
    id,
}: MotionPressableProps) {
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const longPressed = useRef(false)
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
    const cancelLongPress = () => {
        if (timer.current) clearTimeout(timer.current)
        timer.current = null
    }
    const elementRole = role ?? accessibilityRole
    return (
        <button
            type="button"
            id={id}
            data-testid={testID}
            role={elementRole && elementRole !== 'button' ? elementRole : undefined}
            disabled={disabled}
            aria-label={accessibilityLabel}
            aria-description={accessibilityHint}
            aria-disabled={accessibilityState?.disabled ?? disabled}
            aria-selected={accessibilityState?.selected}
            aria-checked={ariaChecked ?? accessibilityState?.checked}
            aria-current={ariaCurrent}
            aria-expanded={accessibilityState?.expanded}
            aria-busy={accessibilityState?.busy}
            className={cx(styles.pressable, className)}
            // The caller's opacity never wins, as in the Pressable this replaces; pressing dims through CSS.
            style={{ ...domStyle(style), opacity: disabled ? disabledOpacity : 1 }}
            onPointerDown={onLongPress ? () => {
                longPressed.current = false
                cancelLongPress()
                timer.current = setTimeout(() => { longPressed.current = true; onLongPress() }, delayLongPress)
            } : undefined}
            onPointerUp={onLongPress ? cancelLongPress : undefined}
            onPointerLeave={onLongPress ? cancelLongPress : undefined}
            onPointerCancel={onLongPress ? cancelLongPress : undefined}
            onClick={event => {
                if (longPressed.current) {
                    longPressed.current = false
                    return
                }
                onPress?.(event)
            }}
        >
            {children}
        </button>
    )
}

export function LivePulse({
    color,
    size = spacing.sm,
    style,
}: {
    color: string
    size?: number
    style?: NativeStyle
}) {
    return <div className={styles.view} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, ...domStyle(style) }} />
}
