import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import { createElement, useEffect, useState, type CSSProperties, type ChangeEvent } from 'react'
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { Sheet } from '@/components/ui/Sheet'
import {
    borderWidth,
    colors,
    controlSize,
    fontWeight,
    radii,
    spacing,
    textStyles,
    typeScale,
} from '@/constants/tokens'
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

const webDateStyle: CSSProperties = {
    height: controlSize.minTouch,
    minHeight: controlSize.minTouch,
    width: '100%',
    paddingLeft: spacing.sm,
    paddingRight: spacing.sm,
    borderRadius: radii.md,
    borderWidth: borderWidth.thin,
    borderStyle: 'solid',
    borderColor: colors.borderLight,
    backgroundColor: colors.bgCard,
    color: colors.textPrimary,
    fontSize: typeScale.row.fontSize,
}

function DateField({
    label,
    value,
    onChange,
}: {
    label: string
    value: string
    onChange: (value: string) => void
}) {
    if (Platform.OS === 'web') {
        return createElement('input', {
            type: 'date',
            value,
            'aria-label': label,
            onChange: (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
            style: webDateStyle,
        })
    }
    return (
        <TextInput
            style={styles.dateInput}
            value={value}
            onChangeText={onChange}
            placeholder="YYYY-MM-DD"
            placeholderTextColor={colors.inputPlaceholder}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={label}
        />
    )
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
        <View style={styles.root}>
            <Pressable
                style={({ pressed }) => [styles.trigger, pressed && styles.triggerPressed]}
                onPress={() => setOpen(true)}
                accessibilityRole="button"
                accessibilityLabel={`${label}: ${periodChoiceLabel(period)}`}
            >
                <Text style={styles.triggerText} numberOfLines={1}>
                    {periodChoiceLabel(period)}
                </Text>
                <MaterialIcons name="expand-more" size={controlSize.icon.md} color={colors.textMuted} aria-hidden />
            </Pressable>
            {period.kind === 'custom' ? (
                <View style={styles.customBlock}>
                    <View style={styles.dateRow}>
                        <View style={styles.dateField}>
                            <Text style={textStyles.sectionLabel}>From</Text>
                            <DateField
                                label={`${label} start date`}
                                value={from}
                                onChange={(value) => updateCustom(value, to)}
                            />
                        </View>
                        <Text style={styles.toText}>to</Text>
                        <View style={styles.dateField}>
                            <Text style={textStyles.sectionLabel}>To</Text>
                            <DateField
                                label={`${label} end date`}
                                value={to}
                                onChange={(value) => updateCustom(from, value)}
                            />
                        </View>
                    </View>
                    {customError ? (
                        <Text style={styles.errorText} accessibilityRole="alert">
                            {customError}
                        </Text>
                    ) : null}
                </View>
            ) : null}
            <Sheet visible={open} title={label} onClose={() => setOpen(false)}>
                <View style={styles.optionList}>
                    {options.map((option) => {
                        const selected = periodChoiceLabel(option.period) === periodChoiceLabel(period)
                        return (
                            <Pressable
                                key={option.key}
                                style={[styles.option, selected && styles.optionSelected]}
                                onPress={() => choose(option.period)}
                                accessibilityRole="button"
                                aria-pressed={selected}
                                accessibilityState={{ selected }}
                            >
                                <Text style={[styles.optionText, selected && styles.optionTextSelected]}>
                                    {option.label}
                                </Text>
                            </Pressable>
                        )
                    })}
                    <Pressable
                        style={[styles.option, period.kind === 'custom' && styles.optionSelected]}
                        onPress={() =>
                            choose({
                                kind: 'custom',
                                from: period.kind === 'custom' ? period.from : addDays(today, -29),
                                to: period.kind === 'custom' ? period.to : today,
                            })
                        }
                        accessibilityRole="button"
                        aria-pressed={period.kind === 'custom'}
                        accessibilityState={{ selected: period.kind === 'custom' }}
                    >
                        <Text
                            style={[
                                styles.optionText,
                                period.kind === 'custom' && styles.optionTextSelected,
                            ]}
                        >
                            Custom dates
                        </Text>
                    </Pressable>
                </View>
            </Sheet>
        </View>
    )
}

const styles = StyleSheet.create({
    root: { flex: 1, minWidth: 0, gap: spacing.xs },
    trigger: {
        minHeight: controlSize.minTouch,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.xs,
        paddingHorizontal: spacing.sm,
        borderRadius: radii.md,
        borderWidth: borderWidth.thin,
        borderColor: colors.borderLight,
        backgroundColor: colors.bgCard,
    },
    triggerPressed: { backgroundColor: colors.primaryLight },
    triggerText: {
        flex: 1,
        minWidth: 0,
        ...typeScale.caption,
        fontWeight: fontWeight.semibold,
        color: colors.textPrimary,
    },
    customBlock: { gap: spacing.xs },
    dateRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.xs },
    dateField: { flex: 1, minWidth: 0, gap: spacing.xxs },
    dateInput: {
        minHeight: controlSize.minTouch,
        paddingHorizontal: spacing.sm,
        borderRadius: radii.md,
        borderWidth: borderWidth.thin,
        borderColor: colors.borderLight,
        backgroundColor: colors.bgCard,
        ...typeScale.caption,
        color: colors.textPrimary,
    },
    toText: { ...typeScale.caption, color: colors.textMuted, paddingBottom: spacing.sm },
    errorText: { ...typeScale.caption, color: colors.warningDark },
    optionList: { gap: spacing.xxs },
    option: {
        minHeight: controlSize.minTouch,
        justifyContent: 'center',
        paddingHorizontal: spacing.md,
        borderRadius: radii.md,
    },
    optionSelected: { backgroundColor: colors.primaryLight },
    optionText: { ...typeScale.row, color: colors.textPrimary },
    optionTextSelected: { color: colors.primaryDark, fontWeight: fontWeight.bold },
})
