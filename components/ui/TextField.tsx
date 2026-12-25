import { forwardRef, type CSSProperties } from 'react'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import styles from './TextField.module.css'

type KeyboardType = 'default' | 'email-address' | 'numeric' | 'number-pad' | 'decimal-pad' | 'phone-pad' | 'url'

type Props = {
    value?: string
    onChangeText?: (text: string) => void
    placeholder?: string
    placeholderTextColor?: string
    keyboardType?: KeyboardType
    autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters'
    autoCorrect?: boolean
    editable?: boolean
    selectTextOnFocus?: boolean
    maxLength?: number
    accessibilityLabel?: string
    autoFocus?: boolean
    /** react-native-web's onEndEditing, which fires on blur. */
    onEndEditing?: () => void
    /** react-native-web's onSubmitEditing: Enter in a single-line field, which then blurs it. */
    onSubmitEditing?: () => void
    /** A one-row textarea that keeps line breaks, like react-native-web's multiline TextInput. */
    multiline?: boolean
    /** A multiline field's rows, as react-native-web's numberOfLines set them. */
    numberOfLines?: number
    id?: string
    testID?: string
    'aria-invalid'?: boolean
    className?: string
    /** A React Native style from a caller that has not converted yet. */
    style?: Parameters<typeof domStyle>[0]
}

// react-native-web's keyboardType mapping to input type and inputmode.
function inputKind(keyboardType: KeyboardType | undefined) {
    switch (keyboardType) {
        case 'email-address': return { type: 'email' }
        case 'numeric': case 'number-pad': return { type: 'text', inputMode: 'numeric' as const }
        case 'decimal-pad': return { type: 'text', inputMode: 'decimal' as const }
        case 'phone-pad': return { type: 'tel' }
        case 'url': return { type: 'url' }
        default: return { type: 'text' }
    }
}

/** react-native-web's bare TextInput: an unstyled input that callers size and color. */
export const TextField = forwardRef<HTMLInputElement, Props>(function TextField({
    value, onChangeText, placeholder, placeholderTextColor, keyboardType, autoCapitalize = 'sentences', autoCorrect = true,
    editable, selectTextOnFocus = false, maxLength, accessibilityLabel, autoFocus, onEndEditing, onSubmitEditing, multiline = false, numberOfLines, id, testID, 'aria-invalid': ariaInvalid, className, style,
}, ref) {
    const placeholderStyle = placeholderTextColor ? { '--placeholder-color': placeholderTextColor } as CSSProperties : undefined
    const Element = multiline ? 'textarea' : 'input'
    return (
        <Element
            // A multiline field's ref is its textarea; callers that hold refs use single-line fields.
            ref={ref as never}
            dir="auto"
            {...multiline ? { rows: numberOfLines ?? 1 } : inputKind(keyboardType)}
            className={cx(styles.input, placeholderTextColor && styles.placeholder, className)}
            style={{ ...placeholderStyle, ...domStyle(style) }}
            value={value}
            onChange={event => onChangeText?.(event.currentTarget.value)}
            onFocus={selectTextOnFocus ? event => event.currentTarget.select() : undefined}
            onBlur={onEndEditing}
            onKeyDown={onSubmitEditing && !multiline ? event => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                onSubmitEditing()
                event.currentTarget.blur()
            } : undefined}
            placeholder={placeholder}
            aria-label={accessibilityLabel}
            aria-invalid={ariaInvalid}
            id={id}
            data-testid={testID}
            autoFocus={autoFocus}
            autoCapitalize={autoCapitalize}
            autoCorrect={autoCorrect ? 'on' : 'off'}
            spellCheck={autoCorrect}
            readOnly={editable === false}
            maxLength={maxLength}
        />
    )
})
