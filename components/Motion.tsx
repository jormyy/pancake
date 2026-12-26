import { useEffect, useRef, useState, type MouseEvent, type ReactNode, type CSSProperties } from 'react'
import { spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './Motion.module.css'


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
    style?: CSSProperties
    className?: string
}

export function MotionView({
    children,
    style,
    className,
}: MotionViewProps) {
    return <div className={cx(styles.view, className)} style={style}>{children}</div>
}

type AccessibilityState = { disabled?: boolean; selected?: boolean; checked?: boolean | 'mixed'; expanded?: boolean; busy?: boolean }

type MotionPressableProps = {
    children: ReactNode
    onClick?: (event: MouseEvent<HTMLButtonElement>) => void
    onLongPress?: () => void
    /** react-native-web's default hold before a long press. */
    delayLongPress?: number
    disabled?: boolean
    disabledOpacity?: number
    style?: CSSProperties
    className?: string
    accessibilityRole?: string
    role?: string
    'aria-label'?: string
    'aria-description'?: string
    accessibilityState?: AccessibilityState
    'aria-checked'?: boolean | 'mixed'
    'aria-current'?: 'date' | 'page' | 'step' | boolean
    'data-testid'?: string
    id?: string
}

/** A pressable surface: a native button that dims while pressed and when disabled, like the Pressable it replaces. */
export function MotionPressable({
    children,
    onClick,
    onLongPress,
    delayLongPress = 500,
    disabled,
    disabledOpacity = 0.58,
    style,
    className,
    accessibilityRole,
    role,
    'aria-label': ariaLabel,
    'aria-description': ariaDescription,
    accessibilityState,
    'aria-checked': ariaChecked,
    'aria-current': ariaCurrent,
    'data-testid': testId,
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
            data-testid={testId}
            role={elementRole && elementRole !== 'button' ? elementRole : undefined}
            disabled={disabled}
            aria-label={ariaLabel}
            aria-description={ariaDescription}
            aria-disabled={accessibilityState?.disabled ?? disabled}
            aria-selected={accessibilityState?.selected}
            aria-checked={ariaChecked ?? accessibilityState?.checked}
            aria-current={ariaCurrent}
            aria-expanded={accessibilityState?.expanded}
            aria-busy={accessibilityState?.busy}
            className={cx(styles.pressable, className)}
            // The caller's opacity never wins, as in the Pressable this replaces; pressing dims through CSS.
            style={{ ...style, opacity: disabled ? disabledOpacity : 1 }}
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
                onClick?.(event)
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
    style?: CSSProperties
}) {
    return <div className={styles.view} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, ...style }} />
}
