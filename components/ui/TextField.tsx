import { forwardRef, type CSSProperties } from 'react'
import { cx } from '@/lib/cx'
import styles from './TextField.module.css'

type Props = {
    value?: string
    onChange?: (text: string) => void
    placeholder?: string
    placeholderColor?: string
    type?: 'text' | 'email' | 'tel' | 'url'
    inputMode?: 'numeric' | 'decimal'
    autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters'
    autoCorrect?: boolean
    readOnly?: boolean
    selectTextOnFocus?: boolean
    maxLength?: number
    'aria-label'?: string
    autoFocus?: boolean
    onBlur?: () => void
    /** Enter in a single-line field, which then blurs it. */
    onSubmit?: () => void
    /** A textarea that keeps line breaks; one row unless `rows` says otherwise. */
    multiline?: boolean
    rows?: number
    id?: string
    'data-testid'?: string
    'aria-invalid'?: boolean
    className?: string
    style?: CSSProperties
}

/** An unstyled text input that callers size and color. */
export const TextField = forwardRef<HTMLInputElement, Props>(function TextField({
    value, onChange, placeholder, placeholderColor, type = 'text', inputMode, autoCapitalize = 'sentences', autoCorrect = true,
    readOnly, selectTextOnFocus = false, maxLength, 'aria-label': ariaLabel, autoFocus, onBlur, onSubmit, multiline = false, rows, id, 'data-testid': testId, 'aria-invalid': ariaInvalid, className, style,
}, ref) {
    const placeholderStyle = placeholderColor ? { '--placeholder-color': placeholderColor } as CSSProperties : undefined
    const Element = multiline ? 'textarea' : 'input'
    return (
        <Element
            // A multiline field's ref is its textarea; callers that hold refs use single-line fields.
            ref={ref as never}
            dir="auto"
            {...multiline ? { rows: rows ?? 1 } : { type, inputMode }}
            className={cx(styles.input, placeholderColor && styles.placeholder, className)}
            style={{ ...placeholderStyle, ...style }}
            value={value}
            onChange={event => onChange?.(event.currentTarget.value)}
            onFocus={selectTextOnFocus ? event => event.currentTarget.select() : undefined}
            onBlur={onBlur}
            onKeyDown={onSubmit && !multiline ? event => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                onSubmit()
                event.currentTarget.blur()
            } : undefined}
            placeholder={placeholder}
            aria-label={ariaLabel}
            aria-invalid={ariaInvalid}
            id={id}
            data-testid={testId}
            autoFocus={autoFocus}
            autoCapitalize={autoCapitalize}
            autoCorrect={autoCorrect ? 'on' : 'off'}
            spellCheck={autoCorrect}
            readOnly={readOnly}
            maxLength={maxLength}
        />
    )
})
