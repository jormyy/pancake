import { useState } from 'react'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { MotionPressable } from '@/components/Motion'
import { Sheet } from '@/components/ui/Sheet'
import { colors, controlSize } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './LineupPinControl.module.css'
import type { LineupPin } from '@/lib/lineup/pins'

const choices = [{ label: 'Start', pin: 'start' }, { label: 'Auto', pin: null }, { label: 'Bench', pin: 'bench' }] as const

export function LineupPinControl({ name, pin, disabled, onChange, compact = false }: {
    name: string
    pin: LineupPin
    disabled: boolean
    onChange: (pin: LineupPin) => void
    compact?: boolean
}) {
    const [open, setOpen] = useState(false)
    const current = choices.find(choice => choice.pin === pin) ?? choices[1]
    const radios = (list: boolean) => <div className={list ? styles.list : styles.control} role="radiogroup" aria-label={`Lineup pin for ${name}`}>
        {choices.map(choice => <MotionPressable key={choice.label}
            className={cx(list ? styles.option : styles.segment, choice.pin === pin && (list ? styles.optionSelected : styles.selected))}
            disabled={disabled} accessibilityRole="radio"
            aria-checked={choice.pin === pin}
            accessibilityLabel={choice.pin ? `Pin ${name} to ${choice.pin}` : `Set ${name} to Auto`}
            accessibilityState={{ checked: choice.pin === pin, disabled }}
            onPress={event => {
                event.stopPropagation()
                setOpen(false)
                if (!disabled && choice.pin !== pin) onChange(choice.pin)
            }}>
            <span className={cx(list ? styles.optionLabel : styles.label, choice.pin === pin && styles.selectedLabel)}>{choice.label}</span>
        </MotionPressable>)}
    </div>
    if (!compact) return radios(false)
    return <>
        <MotionPressable className={cx(styles.trigger, pin != null && styles.triggerPinned)} disabled={disabled}
            accessibilityRole="button" accessibilityLabel={`Lineup pin for ${name}: ${current.label}`}
            accessibilityState={{ disabled, expanded: open }}
            onPress={event => { event.stopPropagation(); setOpen(true) }}>
            <span className={cx(styles.label, pin != null && styles.selectedLabel)}>{current.label}</span>
            {disabled ? null : <MaterialIcons name="expand-more" size={controlSize.icon.sm} color={pin != null ? colors.primaryDark : colors.textMuted} aria-hidden />}
        </MotionPressable>
        <Sheet visible={open} title={`Pin ${name}`} onClose={() => setOpen(false)}>
            {radios(true)}
        </Sheet>
    </>
}
