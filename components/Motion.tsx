import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type CSSProperties } from 'react'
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

type PressButtonProps = {
    children: ReactNode
    onClick?: (event: MouseEvent<HTMLButtonElement>) => void
    onLongPress?: () => void
    /** How long a press is held before it counts as a long press, in milliseconds. */
    delayLongPress?: number
    disabled?: boolean
    disabledOpacity?: number
    style?: CSSProperties
    className?: string
    role?: string
    'aria-label'?: string
    'aria-description'?: string
    'aria-disabled'?: boolean
    'aria-selected'?: boolean
    'aria-checked'?: boolean | 'mixed'
    'aria-expanded'?: boolean
    'aria-busy'?: boolean
    'aria-current'?: 'date' | 'page' | 'step' | boolean
    'data-testid'?: string
    id?: string
}

/** A pressable surface: a native button that dims while pressed and when disabled. */
export function PressButton({
    children,
    onClick,
    onLongPress,
    delayLongPress = 500,
    disabled,
    disabledOpacity = 0.58,
    style,
    className,
    role,
    'aria-label': ariaLabel,
    'aria-description': ariaDescription,
    'aria-disabled': ariaDisabled,
    'aria-selected': ariaSelected,
    'aria-checked': ariaChecked,
    'aria-expanded': ariaExpanded,
    'aria-busy': ariaBusy,
    'aria-current': ariaCurrent,
    'data-testid': testId,
    id,
}: PressButtonProps) {
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const longPressed = useRef(false)
    const canLongPress = !!onLongPress && !disabled && !ariaDisabled && !ariaBusy
    const cancelLongPress = useCallback(() => {
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = null
    }, [])
    // Cancel before a due timer can run, but keep the hold across new inline callbacks.
    useLayoutEffect(() => canLongPress ? cancelLongPress : undefined, [canLongPress, cancelLongPress])
    return (
        <button
            type="button"
            id={id}
            data-testid={testId}
            role={role && role !== 'button' ? role : undefined}
            disabled={disabled}
            aria-label={ariaLabel}
            aria-description={ariaDescription}
            aria-disabled={ariaDisabled ?? disabled}
            aria-selected={ariaSelected}
            aria-checked={ariaChecked}
            aria-current={ariaCurrent}
            aria-expanded={ariaExpanded}
            aria-busy={ariaBusy}
            className={cx(styles.pressable, className)}
            // The caller's opacity never wins; pressing dims through CSS.
            style={{ ...style, opacity: disabled ? disabledOpacity : 1 }}
            onPointerDown={canLongPress ? event => {
                longPressed.current = false
                cancelLongPress()
                const button = event.currentTarget
                if (button.matches(':disabled')) return
                timer.current = setTimeout(() => {
                    timer.current = null
                    if (button.matches(':disabled')) return
                    longPressed.current = true
                    onLongPress()
                }, delayLongPress)
            } : undefined}
            onPointerUp={canLongPress ? cancelLongPress : undefined}
            onPointerLeave={canLongPress ? cancelLongPress : undefined}
            onPointerCancel={canLongPress ? cancelLongPress : undefined}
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
