import { ComponentProps, forwardRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent } from 'react'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { colors, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './Input.module.css'

type IconName = ComponentProps<typeof MaterialIcons>['name']
type KeyboardType = 'default' | 'email-address' | 'numeric' | 'number-pad' | 'decimal-pad' | 'phone-pad' | 'web-search' | 'url'

/** Layout callers still set from React Native style objects; numbers are pixels. */
type ContainerStyle = { flex?: number; minWidth?: number; maxWidth?: number }
type TextStyle = { fontSize?: number; lineHeight?: number; fontWeight?: CSSProperties['fontWeight']; textAlign?: CSSProperties['textAlign'] }

type Props = {
    value?: string
    onChangeText?: (text: string) => void
    onSubmitEditing?: () => void
    onFocus?: (event: FocusEvent<HTMLInputElement>) => void
    onBlur?: (event: FocusEvent<HTMLInputElement>) => void
    label?: string
    error?: string | null
    hint?: string
    leftIcon?: IconName
    placeholder?: string
    secureTextEntry?: boolean
    keyboardType?: KeyboardType
    returnKeyType?: 'done' | 'go' | 'next' | 'search' | 'send'
    autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters'
    autoCorrect?: boolean
    autoComplete?: string
    /** iOS-only in React Native; ignored on the web. */
    textContentType?: string
    autoFocus?: boolean
    editable?: boolean
    maxLength?: number
    accessibilityLabel?: string
    'aria-label'?: string
    nativeID?: string
    testID?: string
    containerStyle?: ContainerStyle
    style?: TextStyle
}

// react-native-web's keyboardType mapping to input type and inputmode.
function inputKind(keyboardType: KeyboardType | undefined, secure: boolean) {
    if (secure) return { type: 'password' }
    switch (keyboardType) {
        case 'email-address': return { type: 'email' }
        case 'numeric': case 'number-pad': return { type: 'text', inputMode: 'numeric' as const }
        case 'decimal-pad': return { type: 'text', inputMode: 'decimal' as const }
        case 'phone-pad': return { type: 'tel' }
        case 'web-search': return { type: 'search' }
        case 'url': return { type: 'url' }
        default: return { type: 'text' }
    }
}

const px = (style: TextStyle | undefined): CSSProperties | undefined => style && {
    ...style,
    ...(style.lineHeight != null ? { lineHeight: `${style.lineHeight}px` } : {}),
}

export const Input = forwardRef<HTMLInputElement, Props>(function Input({
    value, onChangeText, onSubmitEditing, onFocus, onBlur, label, error, hint, leftIcon, placeholder,
    secureTextEntry = false, keyboardType, returnKeyType, autoCapitalize = 'sentences', autoCorrect = true, autoComplete,
    autoFocus, editable, maxLength, accessibilityLabel, 'aria-label': ariaLabel, nativeID, testID, containerStyle, style,
}, ref) {
    const [focused, setFocused] = useState(false)
    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.defaultPrevented || !onSubmitEditing) return
        event.preventDefault()
        onSubmitEditing()
        const input = event.currentTarget
        setTimeout(() => input.blur(), 0)
    }
    return (
        <div className={styles.container} style={containerStyle}>
            {label ? <span className={styles.label} id={nativeID ? `${nativeID}-label` : undefined}>{label}</span> : null}
            <div className={cx(styles.field, focused && styles.focused, error && styles.error)}>
                {leftIcon ? (
                    <MaterialIcons name={leftIcon} size={18} color={focused ? colors.primary : colors.textMuted} style={{ marginRight: spacing.md }} />
                ) : null}
                <input
                    ref={ref}
                    className={cx(styles.input, leftIcon && styles.withIcon)}
                    style={px(style)}
                    {...inputKind(keyboardType, secureTextEntry)}
                    value={value}
                    onChange={event => onChangeText?.(event.currentTarget.value)}
                    onKeyDown={onKeyDown}
                    onFocus={event => { setFocused(true); onFocus?.(event) }}
                    onBlur={event => { setFocused(false); onBlur?.(event) }}
                    placeholder={placeholder}
                    aria-label={ariaLabel ?? accessibilityLabel ?? label}
                    id={nativeID}
                    data-testid={testID}
                    autoCapitalize={autoCapitalize}
                    autoCorrect={autoCorrect ? 'on' : 'off'}
                    spellCheck={autoCorrect}
                    autoComplete={autoComplete}
                    autoFocus={autoFocus}
                    enterKeyHint={returnKeyType}
                    readOnly={editable === false}
                    maxLength={maxLength}
                />
            </div>
            {error ? <span className={styles.errorText} aria-live="polite">{error}</span>
                : hint ? <span className={styles.hint}>{hint}</span> : null}
        </div>
    )
})
