import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import type { KeyboardEvent } from 'react'
import {
    NOMINATION_ORDER_MODES,
    NOMINATION_ORDER_MODE_LABELS,
    ROOKIE_TIMER_EXPIRY_BEHAVIORS,
    ROOKIE_TIMER_EXPIRY_BEHAVIOR_LABELS,
    type NominationOrderMode,
    type RookieTimerExpiryBehavior,
} from '@/lib/draft'
import type { MockDraftRoomKind } from '@/lib/mockDraftRooms'
import { colors } from '@/constants/tokens'
import { TextField } from '@/components/ui/TextField'
import { cx } from '@/lib/cx'
import styles from './DraftChips.module.css'
import { nextRovingIndex } from '@/components/ui/rovingFocus'
import {
    DRAFT_TIMER_MAX_SECONDS,
    DRAFT_TIMER_MIN_SECONDS,
    ROOKIE_TIMER_MIN_SECONDS,
    ROOKIE_TIMER_MAX_SECONDS,
    formatDraftDuration,
    type DraftTimerOption,
    type RookieRoundOption,
} from '@/lib/draft-options'

type ChipValue = string | number
type ChipOption<T extends ChipValue> = {
    value: T
    label: string
}

const DRAFT_TIMER_OPTIONS = [15, 30] as const
const ROOKIE_ROUND_OPTIONS = [2, 3] as const

export const MOCK_ROOM_TYPE_CHIPS: readonly ChipOption<MockDraftRoomKind>[] = [
    { value: 'auction', label: 'Auction' },
    { value: 'snake', label: 'Rookie' },
]
const DRAFT_TIMER_CHIPS: readonly ChipOption<DraftTimerOption>[] =
    DRAFT_TIMER_OPTIONS.map((value) => ({ value, label: `${value}s` }))
export const ROOKIE_ROUND_CHIPS: readonly ChipOption<RookieRoundOption>[] =
    ROOKIE_ROUND_OPTIONS.map((value) => ({ value, label: String(value) }))
export const NOMINATION_ORDER_CHIPS: readonly ChipOption<NominationOrderMode>[] =
    NOMINATION_ORDER_MODES.map((value) => ({ value, label: NOMINATION_ORDER_MODE_LABELS[value] }))
export const ROOKIE_TIMER_EXPIRY_CHIPS: readonly ChipOption<RookieTimerExpiryBehavior>[] =
    ROOKIE_TIMER_EXPIRY_BEHAVIORS.map((value) => ({ value, label: ROOKIE_TIMER_EXPIRY_BEHAVIOR_LABELS[value] }))

const INTERACTIVE_ROLES = new Set([
    'alertdialog',
    'button',
    'checkbox',
    'combobox',
    'dialog',
    'link',
    'menuitem',
    'radio',
    'switch',
    'tab',
    'textbox',
])

export type DraftControlProps = {
    nominationMode: NominationOrderMode
    onNominationModeChange: (value: NominationOrderMode) => void
    draftTimerSeconds: DraftTimerOption
    onDraftTimerSecondsChange: (value: DraftTimerOption) => void
    rookieRounds: RookieRoundOption
    onRookieRoundsChange: (value: RookieRoundOption) => void
    rookieTimerExpiryBehavior: RookieTimerExpiryBehavior
    onRookieTimerExpiryBehaviorChange: (value: RookieTimerExpiryBehavior) => void
}

function draftChipId(idBase: string, value: ChipValue) {
    return `${idBase}-${String(value).replace(/[^a-zA-Z0-9_-]/g, '-')}`
}

function shouldRecoverDraftChipFocus(target: HTMLElement) {
    const active = document.activeElement
    if (!active || active === target || active === document.body) return true
    if (!(active instanceof HTMLElement)) return false

    const role = active.getAttribute('role')
    if (role === 'radio') return true
    if (role && INTERACTIVE_ROLES.has(role)) return false
    if (['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName)) return false
    return !active.isContentEditable
}

function focusDraftChip(idBase: string, value: ChipValue, shouldFocus: () => boolean) {
    if (typeof document === 'undefined') return
    const focus = () => {
        if (!shouldFocus()) return
        const target = document.getElementById(draftChipId(idBase, value))
        if (target instanceof HTMLElement && shouldRecoverDraftChipFocus(target)) target.focus()
    }

    requestAnimationFrame(focus)
    setTimeout(focus, 150)
}

export function DraftChips<T extends ChipValue>({
    options,
    selectedValue,
    onSelect,
    groupLabel,
    accessibilityLabelForOption,
    compact = false,
    dense = false,
}: {
    options: readonly ChipOption<T>[]
    selectedValue: T
    onSelect: (value: T) => void
    groupLabel: string
    accessibilityLabelForOption?: (option: ChipOption<T>) => string
    compact?: boolean
    dense?: boolean
}) {
    const generatedId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
    const idBase = `draft-chip-${generatedId}`
    const pendingFocusValue = useRef<T | null>(null)
    const focusRequestId = useRef(0)

    const scheduleChipFocus = useCallback((value: T) => {
        const requestId = ++focusRequestId.current
        focusDraftChip(idBase, value, () => focusRequestId.current === requestId)
    }, [idBase])

    useEffect(() => {
        if (pendingFocusValue.current !== selectedValue) return
        pendingFocusValue.current = null
        scheduleChipFocus(selectedValue)
    }, [scheduleChipFocus, selectedValue])

    function selectValue(value: T) {
        pendingFocusValue.current = value
        onSelect(value)
        scheduleChipFocus(value)
    }

    function handleKeyDown(event: KeyboardEvent, index: number) {
        const nextIndex = nextRovingIndex(index, event.key, options.length)
        if (nextIndex == null) return

        event.preventDefault()
        selectValue(options[nextIndex].value)
    }

    return (
        <div className={cx(styles.row, compact && styles.rowCompact)} role="radiogroup" aria-label={groupLabel} aria-orientation="horizontal">
            {options.map((option, index) => {
                const selected = selectedValue === option.value
                return (
                    <button
                        key={String(option.value)}
                        type="button"
                        id={draftChipId(idBase, option.value)}
                        className={cx(dense ? styles.chipDense : styles.chip, selected && styles.chipOn)}
                        onClick={() => selectValue(option.value)}
                        onKeyDown={event => handleKeyDown(event, index)}
                        role="radio"
                        aria-label={accessibilityLabelForOption?.(option) ?? option.label}
                        aria-checked={selected}
                        tabIndex={selected ? 0 : -1}
                    >
                        <span className={cx(styles.chipText, selected && styles.chipTextOn)}>{option.label}</span>
                    </button>
                )
            })}
        </div>
    )
}

const draftTimerChipLabel = (option: ChipOption<DraftTimerOption>) => `${option.value} seconds`
export const rookieRoundChipLabel = (option: ChipOption<RookieRoundOption>) => `${option.value} rounds`
export const mockRoomTypeChipLabel = (option: ChipOption<MockDraftRoomKind>) => `${option.label} room`

export function DraftTimerControl({
    selectedValue,
    onSelect,
    groupLabel,
    compact = false,
    rookie = false,
    onValidityChange,
}: {
    selectedValue: DraftTimerOption
    onSelect: (value: DraftTimerOption) => void
    groupLabel: string
    compact?: boolean
    rookie?: boolean
    onValidityChange?: (valid: boolean) => void
}) {
    const presets = rookie ? [60, 300, 3600, 86400, 604800] : [...DRAFT_TIMER_OPTIONS]
    const minimum = rookie ? ROOKIE_TIMER_MIN_SECONDS : DRAFT_TIMER_MIN_SECONDS
    const maximum = rookie ? ROOKIE_TIMER_MAX_SECONDS : DRAFT_TIMER_MAX_SECONDS
    const invalidMessage = rookie ? 'Enter 1 minute through 7 days.' : 'Enter 5 through 3600 seconds.'
    const initialUnit = rookie ? selectedValue % 86400 === 0 ? 86400 : selectedValue % 3600 === 0 ? 3600 : 60 : 1
    const [durationUnit, setDurationUnit] = useState({ rookie, unit: initialUnit })
    if (durationUnit.rookie !== rookie) setDurationUnit({ rookie, unit: initialUnit })
    const unit = durationUnit.rookie === rookie ? durationUnit.unit : initialUnit
    const setUnit = (value: number) => setDurationUnit({ rookie, unit: value })
    const unitRef = useRef(unit)
    unitRef.current = unit
    const [customText, setCustomText] = useState('')
    const [error, setError] = useState<string | null>(null)
    const customSelected = !presets.includes(selectedValue)
    useUnsentFormUpdate(customText !== (customSelected ? String(selectedValue / unit) : '') || unit !== initialUnit, 'draft timer input')

    useEffect(() => {
        const currentUnit = unitRef.current
        setCustomText((text) => {
            // A preset can be a prefix of the edit (30 in 305), not a preset click.
            if (Number(text) * currentUnit === selectedValue) return text
            return customSelected ? String(selectedValue / currentUnit) : ''
        })
        const valid = Number.isInteger(selectedValue) && selectedValue >= minimum && selectedValue <= maximum
        setError(valid ? null : invalidMessage)
        onValidityChange?.(valid)
    }, [selectedValue, customSelected, minimum, maximum, invalidMessage, onValidityChange])

    function commitCustom(text = customText, durationUnit = unit) {
        const seconds = Number(text) * durationUnit
        if (!text.trim() || !Number.isInteger(seconds) || seconds < minimum || seconds > maximum) {
            setError(invalidMessage)
            onValidityChange?.(false)
            return
        }
        setError(null)
        onValidityChange?.(true)
        onSelect(seconds)
    }

    return (
        <div className={styles.timer}>
            <div className={cx(styles.timerControl, compact && styles.timerControlCompact)}>
                <div className={rookie ? styles.rookieTimerPresets : styles.timerPresetWrap}>
                    <DraftChips
                        options={rookie ? presets.map(value => ({ value, label: formatDraftDuration(value) })) : DRAFT_TIMER_CHIPS}
                        selectedValue={customSelected ? -1 : selectedValue}
                        onSelect={value => { setError(null); setCustomText(''); onValidityChange?.(true); onSelect(value) }}
                        groupLabel={groupLabel}
                        accessibilityLabelForOption={draftTimerChipLabel}
                        compact={compact}
                        dense={rookie}
                    />
                </div>
                <div className={cx(styles.customTimerField, customSelected && styles.customTimerFieldActive)}>
                    <span className={cx(styles.customTimerLabel, customSelected && styles.customTimerLabelActive)}>Custom</span>
                    <TextField
                        className={styles.customTimerInput}
                        value={customText}
                        onChange={text => {
                            setCustomText(text)
                            const seconds = Number(text) * unit
                            if (text.trim() && Number.isInteger(seconds) && seconds >= minimum && seconds <= maximum) {
                                setError(null)
                                onValidityChange?.(true)
                                onSelect(seconds)
                            } else {
                                setError(invalidMessage)
                                onValidityChange?.(false)
                            }
                        }}
                        onBlur={() => commitCustom()}
                        onSubmit={() => commitCustom()}
                        inputMode="decimal"
                        placeholder={rookie ? unit === 86400 ? 'days' : unit === 3600 ? 'hours' : 'min' : 'sec'}
                        placeholderColor={colors.inputPlaceholder}
                        aria-label={rookie ? 'Custom pick duration' : 'Custom timer seconds'}
                    />
                </div>
                {rookie ? <div className={styles.timerUnits}><DraftChips
                options={[{ value: 60, label: 'Minutes' }, { value: 3600, label: 'Hours' }, { value: 86400, label: 'Days' }]}
                selectedValue={unit}
                onSelect={value => {
                    setUnit(value)
                    if (customText) commitCustom(customText, value)
                }}
                groupLabel="Pick duration unit"
                compact
                dense
            /></div> : null}
            </div>
            {error ? <span role="alert" className={styles.error}>{error}</span> : null}
        </div>
    )
}
