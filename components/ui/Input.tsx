import { ComponentProps, forwardRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent } from 'react'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { colors, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './Input.module.css'

type IconName = ComponentProps<typeof MaterialIcons>['name']

/** Styles callers set; numbers are pixels. */
type ContainerStyle = { flex?: number; minWidth?: number; maxWidth?: number }
type TextStyle = { fontSize?: number; lineHeight?: number; fontWeight?: CSSProperties['fontWeight']; textAlign?: CSSProperties['textAlign'] }

type Props = {
    value?: string
    onChange?: (text: string) => void
    onSubmit?: () => void
    onFocus?: (event: FocusEvent<HTMLInputElement>) => void
    onBlur?: (event: FocusEvent<HTMLInputElement>) => void
    label?: string
    error?: string | null
    hint?: string
    leftIcon?: IconName
    placeholder?: string
    type?: 'text' | 'email' | 'password' | 'tel' | 'search' | 'url'
    inputMode?: 'numeric' | 'decimal'
    enterKeyHint?: 'done' | 'go' | 'next' | 'search' | 'send'
    autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters'
    autoCorrect?: boolean
    autoComplete?: string
    autoFocus?: boolean
    readOnly?: boolean
    maxLength?: number
    'aria-label'?: string
    id?: string
    'data-testid'?: string
    containerStyle?: ContainerStyle
    style?: TextStyle
}

const px = (style: TextStyle | undefined): CSSProperties | undefined => style && {
    ...style,
    ...(style.lineHeight != null ? { lineHeight: `${style.lineHeight}px` } : {}),
}

export const Input = forwardRef<HTMLInputElement, Props>(function Input({
    value, onChange, onSubmit, onFocus, onBlur, label, error, hint, leftIcon, placeholder,
    type = 'text', inputMode, enterKeyHint, autoCapitalize = 'sentences', autoCorrect = true, autoComplete,
    autoFocus, readOnly, maxLength, 'aria-label': ariaLabel, id, 'data-testid': testId, containerStyle, style,
}, ref) {
    const [focused, setFocused] = useState(false)
    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.defaultPrevented || !onSubmit) return
        event.preventDefault()
        onSubmit()
        const input = event.currentTarget
        setTimeout(() => input.blur(), 0)
    }
    return (
        <div className={styles.container} style={containerStyle}>
            {label ? <span className={styles.label} id={id ? `${id}-label` : undefined}>{label}</span> : null}
            <div className={cx(styles.field, focused && styles.focused, error && styles.error)}>
                {leftIcon ? (
                    <MaterialIcons name={leftIcon} size={18} color={focused ? colors.primary : colors.textMuted} style={{ marginRight: spacing.md }} />
                ) : null}
                <input
                    ref={ref}
                    className={cx(styles.input, leftIcon && styles.withIcon)}
                    style={px(style)}
                    type={type}
                    inputMode={inputMode}
                    value={value}
                    onChange={event => onChange?.(event.currentTarget.value)}
                    onKeyDown={onKeyDown}
                    onFocus={event => { setFocused(true); onFocus?.(event) }}
                    onBlur={event => { setFocused(false); onBlur?.(event) }}
                    placeholder={placeholder}
                    aria-label={ariaLabel ?? label}
                    id={id}
                    data-testid={testId}
                    autoCapitalize={autoCapitalize}
                    autoCorrect={autoCorrect ? 'on' : 'off'}
                    spellCheck={autoCorrect}
                    autoComplete={autoComplete}
                    autoFocus={autoFocus}
                    enterKeyHint={enterKeyHint}
                    readOnly={readOnly}
                    maxLength={maxLength}
                />
            </div>
            {error ? <span className={styles.errorText} aria-live="polite">{error}</span>
                : hint ? <span className={styles.hint}>{hint}</span> : null}
        </div>
    )
})
