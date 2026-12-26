import { WeekDay } from '@/lib/lineup'
import { useLeagueDay } from '@/hooks/use-league-day'
import { cx } from '@/lib/cx'
import styles from './DaySelector.module.css'
import { MotionPressable } from '@/components/Motion'
import { dateFormatter } from '@/lib/date-format'

const fullWeekday = dateFormatter('en-US', { weekday: 'long', month: 'long', day: 'numeric' })

function accessibleDayLabel(day: WeekDay) {
    const fullDate = fullWeekday.format(new Date(`${day.date}T12:00:00`))
    return day.hasGames ? fullDate : `${fullDate}, no games`
}

export function DaySelector({
    days,
    selectedDate,
    onSelect,
    compact = false,
    disabled = false,
    timezone,
}: {
    days: WeekDay[]
    selectedDate: string
    onSelect: (date: string) => void
    compact?: boolean
    disabled?: boolean
    timezone?: string | null
}) {
    const today = useLeagueDay(timezone)
    return (
        <div className={compact ? styles.contentCompact : styles.content}>
            {days.map((day) => {
                const isSelected = day.date === selectedDate
                const isToday = day.date === today
                const isPast = day.date < today
                const isFuture = !isToday && !isPast
                return (
                    <MotionPressable
                        key={day.date}
                        className={cx(
                            styles.cell,
                            compact && styles.cellCompact,
                            isSelected && styles.cellSelected,
                            isToday && !isSelected && styles.cellToday,
                        )}
                        onPress={() => onSelect(day.date)}
                        disabled={disabled}
                        accessibilityLabel={accessibleDayLabel(day)}
                        accessibilityState={{ selected: isSelected, disabled }}
                        aria-current={isSelected ? 'date' : undefined}
                    >
                        <span className={cx(styles.label, compact && styles.labelCompact, isSelected && styles.labelSelected, !day.hasGames && styles.labelFaint)}>
                            {day.dayLabel}
                        </span>
                        <span className={cx(styles.num, compact && styles.numCompact, isSelected && styles.numSelected, !day.hasGames && styles.numFaint)}>
                            {day.dateNum}
                        </span>
                        {day.hasGames && isToday && (
                            <div className={cx(styles.dot, isSelected && styles.dotSelected)} />
                        )}
                        {day.hasGames && isPast && (
                            <div className={cx(styles.dash, isSelected && styles.dashSelected)} />
                        )}
                        {isFuture && <div className={styles.indicatorSpacer} />}
                    </MotionPressable>
                )
            })}
        </div>
    )
}
