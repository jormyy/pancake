import MaterialIcons from '@/components/ui/MaterialIcons'
import { Children, Fragment, isValidElement, type ReactNode } from 'react'
import { colors } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './SettingsGroup.module.css'

export function SettingsGroup({ title, footer, children }: { title?: string; footer?: string; children: ReactNode }) {
    const rows = Children.toArray(children).filter(isValidElement)
    return (
        <div className={styles.group}>
            {title ? <span className={styles.groupTitle} role="heading" aria-level={2}>{title}</span> : null}
            <div className={styles.card}>
                {rows.map((row, index) => (
                    <Fragment key={row.key ?? index}>
                        {index > 0 ? <div className={styles.divider} /> : null}
                        {row}
                    </Fragment>
                ))}
            </div>
            {footer ? <span className={styles.groupFooter}>{footer}</span> : null}
        </div>
    )
}

export function SettingsRow({
    label,
    detail,
    value,
    accessory,
    onPress,
    disabled = false,
    tone = 'default',
    chevron,
    role = 'button',
    checked,
    accessibilityLabel,
    reserveValue = false,
}: {
    label: string
    detail?: string
    value?: string | null
    accessory?: ReactNode
    onPress?: () => void
    disabled?: boolean
    tone?: 'default' | 'danger'
    chevron?: boolean
    role?: 'button' | 'switch'
    checked?: boolean
    accessibilityLabel?: string
    reserveValue?: boolean
}) {
    const showChevron = chevron ?? (onPress != null && role === 'button' && accessory == null)
    const content = (
        <>
            <div className={styles.labelBlock}>
                <span className={cx(styles.label, tone === 'danger' && styles.danger)}>{label}</span>
                {detail ? <span className={styles.detail}>{detail}</span> : null}
            </div>
            {value != null ? <span className={cx(styles.value, reserveValue && styles.reservedValue)}>{value}</span> : null}
            {accessory}
            {showChevron ? <MaterialIcons name="chevron-right" size={20} color={colors.textMuted} /> : null}
        </>
    )
    if (!onPress) {
        return <div className={styles.row} aria-label={accessibilityLabel}>{content}</div>
    }
    // A native button toggles once on Space or Enter, so a switch needs no key handling of its own.
    return (
        <button
            type="button"
            onClick={onPress}
            disabled={disabled}
            role={role === 'switch' ? 'switch' : undefined}
            aria-checked={role === 'switch' ? checked : undefined}
            aria-label={accessibilityLabel ?? label}
            className={cx(styles.row, styles.pressable)}
        >
            {content}
        </button>
    )
}

export function SettingsToggle({ on }: { on: boolean }) {
    return (
        <div className={cx(styles.toggle, on && styles.toggleOn)} aria-hidden>
            <div className={cx(styles.toggleKnob, on && styles.toggleKnobOn)} />
        </div>
    )
}
