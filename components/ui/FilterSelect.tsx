import MaterialIcons from '@/components/ui/MaterialIcons'
import { useState, type ReactNode } from 'react'
import { colors, controlSize } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './FilterSelect.module.css'
import { Sheet } from './Sheet'

type FilterOption<T extends string> = { key: T; label: string }

type Variant = 'field' | 'chip'

const caretStyle = { flexShrink: 0 }

function FilterTrigger({
    variant,
    label,
    summary,
    active,
    onPress,
}: {
    variant: Variant
    label: string
    summary: string
    active: boolean
    onPress: () => void
}) {
    if (variant === 'chip') {
        return (
            <button type="button" className={cx(styles.chip, active && styles.chipActive)} onClick={onPress} aria-label={`${label}: ${summary}`}>
                <span className={cx(styles.chipText, styles.oneLine, active && styles.chipTextActive)}>
                    {active ? summary : label}
                </span>
                <MaterialIcons name="expand-more" size={controlSize.icon.md} color={active ? colors.primaryDark : colors.textMuted} style={caretStyle} aria-hidden />
            </button>
        )
    }
    return (
        <div className={styles.fieldWrap}>
            <span className={styles.fieldLabel}>{label}</span>
            <button type="button" className={styles.fieldButton} onClick={onPress} aria-label={`${label}: ${summary}`}>
                <span className={styles.fieldValue}>{summary}</span>
                <MaterialIcons name="expand-more" size={controlSize.icon.md} color={colors.textMuted} style={caretStyle} aria-hidden />
            </button>
        </div>
    )
}

export function FilterSelect<T extends string>({
    label,
    value,
    options,
    onChange,
    variant = 'field',
}: {
    label: string
    value: T
    options: readonly FilterOption<T>[]
    onChange: (value: T) => void
    variant?: Variant
}) {
    const [open, setOpen] = useState(false)
    const current = options.find((option) => option.key === value) ?? options[0]

    return (
        <>
            <FilterTrigger
                variant={variant}
                label={label}
                summary={current.label}
                active={current.key !== options[0].key}
                onPress={() => setOpen(true)}
            />
            <Sheet visible={open} title={label} onClose={() => setOpen(false)}>
                <div className={styles.optionList}>
                    {options.map((option) => {
                        const selected = option.key === value
                        return (
                            <button
                                type="button"
                                key={option.key}
                                className={cx(styles.option, selected && styles.optionSelected)}
                                onClick={() => {
                                    onChange(option.key)
                                    setOpen(false)
                                }}
                                aria-pressed={selected}
                            >
                                <span className={cx(styles.optionText, selected && styles.optionTextSelected)}>
                                    {option.label}
                                </span>
                            </button>
                        )
                    })}
                </div>
            </Sheet>
        </>
    )
}

export function MultiSelect<T extends string>({
    label,
    options,
    selected,
    onChange,
    pluralLabel = 'selected',
    clearAccessibilityLabel,
    renderLeading,
    variant = 'field',
}: {
    label: string
    options: readonly FilterOption<T>[]
    selected: T[]
    onChange: (values: T[]) => void
    pluralLabel?: string
    clearAccessibilityLabel?: string
    renderLeading?: (key: T) => ReactNode
    variant?: Variant
}) {
    const [open, setOpen] = useState(false)
    const selectedLabels = options.filter((option) => selected.includes(option.key)).map((option) => option.label)
    const summary = selectedLabels.length === 0
        ? 'All'
        : selectedLabels.length === 1
            ? selectedLabels[0]
            : `${selectedLabels.length} ${pluralLabel}`
    const toggle = (key: T) =>
        onChange(selected.includes(key) ? selected.filter((value) => value !== key) : [...selected, key])

    return (
        <>
            <FilterTrigger
                variant={variant}
                label={label}
                summary={summary}
                active={selected.length > 0}
                onPress={() => setOpen(true)}
            />
            <Sheet visible={open} title={label} onClose={() => setOpen(false)}>
                <div className={styles.multiGrid}>
                    {options.map((option) => {
                        const active = selected.includes(option.key)
                        return (
                            <button
                                type="button"
                                key={option.key}
                                className={cx(styles.multiChip, active && styles.chipActive)}
                                onClick={() => toggle(option.key)}
                                role="checkbox"
                                aria-checked={active}
                                aria-label={option.label}
                            >
                                {renderLeading?.(option.key)}
                                <span className={cx(styles.chipText, active && styles.chipTextActive)}>{option.label}</span>
                            </button>
                        )
                    })}
                </div>
                <div className={styles.multiActions}>
                    {selected.length > 0 ? (
                        <button type="button" className={styles.multiClear} onClick={() => onChange([])} aria-label={clearAccessibilityLabel ?? `Clear ${label}`}>
                            <span className={styles.multiClearText}>Clear</span>
                        </button>
                    ) : null}
                    <button type="button" className={styles.multiDone} onClick={() => setOpen(false)} aria-label="Done">
                        <span className={styles.multiDoneText}>Done</span>
                    </button>
                </div>
            </Sheet>
        </>
    )
}
