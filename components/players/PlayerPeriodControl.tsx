import MaterialIcons from '@/components/ui/MaterialIcons'
import { useEffect, useState } from 'react'
import { Sheet } from '@/components/ui/Sheet'
import { colors, controlSize } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './PlayerPeriodControl.module.css'
import {
    addDays,
    isIsoDate,
    periodChoiceLabel,
    seasonLabel,
    type ComparePeriod,
} from '@/lib/player-compare'

type Props = {
    period: ComparePeriod
    seasons: number[]
    today: string
    label: string
    onChange: (period: ComparePeriod) => void
}

type PeriodOption = { key: string; label: string; period: ComparePeriod }

function DateField({
    label,
    value,
    onChange,
}: {
    label: string
    value: string
    onChange: (value: string) => void
}) {
    return <input type="date" value={value} aria-label={label} onChange={event => onChange(event.target.value)} className={styles.dateInput} />
}

export function PlayerPeriodControl({ period, seasons, today, label, onChange }: Props) {
    const [open, setOpen] = useState(false)
    const [from, setFrom] = useState(period.kind === 'custom' ? period.from : '')
    const [to, setTo] = useState(period.kind === 'custom' ? period.to : '')

    useEffect(() => {
        if (period.kind === 'custom') {
            setFrom(period.from)
            setTo(period.to)
        }
    }, [period])

    const options: PeriodOption[] = [
        { key: 'current', label: 'This season', period: { kind: 'current' } },
        { key: '7', label: 'Past 7 days', period: { kind: 'recent', days: 7 } },
        { key: '15', label: 'Past 15 days', period: { kind: 'recent', days: 15 } },
        { key: '30', label: 'Past 30 days', period: { kind: 'recent', days: 30 } },
        { key: 'all', label: 'All records', period: { kind: 'all' } },
        { key: 'rookie', label: 'Rookie season', period: { kind: 'rookie' } },
        ...seasons.map((seasonYear) => ({
            key: `season-${seasonYear}`,
            label: seasonLabel(seasonYear),
            period: { kind: 'season', seasonYear } as ComparePeriod,
        })),
    ]

    const choose = (next: ComparePeriod) => {
        onChange(next)
        setOpen(false)
    }

    const updateCustom = (nextFrom: string, nextTo: string) => {
        setFrom(nextFrom)
        setTo(nextTo)
        if (isIsoDate(nextFrom) && isIsoDate(nextTo) && nextFrom <= nextTo) {
            onChange({ kind: 'custom', from: nextFrom, to: nextTo })
        }
    }

    const customError =
        period.kind !== 'custom'
            ? null
            : !isIsoDate(from) || !isIsoDate(to)
              ? 'Enter real dates as YYYY-MM-DD.'
              : from > to
                ? 'Start must be on or before end.'
                : null

    return (
        <div className={styles.root}>
            <button
                type="button"
                className={styles.trigger}
                onClick={() => setOpen(true)}
                aria-label={`${label}: ${periodChoiceLabel(period)}`}
            >
                <span className={styles.triggerText}>
                    {periodChoiceLabel(period)}
                </span>
                <MaterialIcons name="expand-more" size={controlSize.icon.md} color={colors.textMuted} aria-hidden />
            </button>
            {period.kind === 'custom' ? (
                <div className={styles.customBlock}>
                    <div className={styles.dateRow}>
                        <div className={styles.dateField}>
                            <span className={styles.fieldLabel}>From</span>
                            <DateField
                                label={`${label} start date`}
                                value={from}
                                onChange={(value) => updateCustom(value, to)}
                            />
                        </div>
                        <span className={styles.toText}>to</span>
                        <div className={styles.dateField}>
                            <span className={styles.fieldLabel}>To</span>
                            <DateField
                                label={`${label} end date`}
                                value={to}
                                onChange={(value) => updateCustom(from, value)}
                            />
                        </div>
                    </div>
                    {customError ? (
                        <span className={styles.errorText} role="alert">
                            {customError}
                        </span>
                    ) : null}
                </div>
            ) : null}
            <Sheet visible={open} title={label} onClose={() => setOpen(false)}>
                <div className={styles.optionList}>
                    {options.map((option) => {
                        const selected = periodChoiceLabel(option.period) === periodChoiceLabel(period)
                        return (
                            <button
                                type="button"
                                key={option.key}
                                className={cx(styles.option, selected && styles.optionSelected)}
                                onClick={() => choose(option.period)}
                                aria-pressed={selected}
                            >
                                <span className={cx(styles.optionText, selected && styles.optionTextSelected)}>
                                    {option.label}
                                </span>
                            </button>
                        )
                    })}
                    <button
                        type="button"
                        className={cx(styles.option, period.kind === 'custom' && styles.optionSelected)}
                        onClick={() =>
                            choose({
                                kind: 'custom',
                                from: period.kind === 'custom' ? period.from : addDays(today, -29),
                                to: period.kind === 'custom' ? period.to : today,
                            })
                        }
                        aria-pressed={period.kind === 'custom'}
                    >
                        <span className={cx(styles.optionText, period.kind === 'custom' && styles.optionTextSelected)}>
                            Custom dates
                        </span>
                    </button>
                </div>
            </Sheet>
        </div>
    )
}
