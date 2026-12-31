import { WeekDay } from '@/lib/lineup'
import { useLeagueDay } from '@/hooks/use-league-day'
import { cx } from '@/lib/cx'
import styles from './DaySelector.module.css'
import { PressButton } from '@/components/Motion'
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
    matchup = false,
    disabled = false,
    timezone,
}: {
    days: WeekDay[]
    selectedDate: string
    onSelect: (date: string) => void
    compact?: boolean
    matchup?: boolean
    disabled?: boolean
    timezone?: string | null
}) {
    const today = useLeagueDay(timezone)
    return (
        <div className={cx(compact ? styles.contentCompact : styles.content, matchup && styles.matchup)}>
            {days.map((day) => {
                const isSelected = day.date === selectedDate
                const isToday = day.date === today
                const selectedCell = isSelected && !matchup
                const showDot = isToday && (day.hasGames || matchup)
                const showDash = day.date < today && day.hasGames
                const reserveSpace = day.date > today || (matchup && !showDot && !showDash)
                return (
                    <PressButton
                        key={day.date}
                        className={cx(
                            styles.cell,
                            compact && styles.cellCompact,
                            selectedCell && styles.cellSelected,
                            !matchup && isToday && !isSelected && styles.cellToday,
                        )}
                        onClick={() => onSelect(day.date)}
                        disabled={disabled}
                        aria-label={accessibleDayLabel(day)}
                        aria-selected={isSelected} aria-disabled={disabled}
                        aria-current={isSelected ? 'date' : undefined}
                    >
                        <span className={cx(styles.label, compact && styles.labelCompact, selectedCell && styles.labelSelected, !day.hasGames && styles.labelFaint)}>
                            {day.dayLabel}
                        </span>
                        <span className={cx(styles.num, compact && styles.numCompact, isSelected && styles.numSelected, !day.hasGames && styles.numFaint)}>
                            {day.dateNum}
                        </span>
                        {showDot && (
                            <div className={cx(styles.dot, selectedCell && styles.dotSelected)} />
                        )}
                        {showDash && (
                            <div className={cx(styles.dash, selectedCell && styles.dashSelected)} />
                        )}
                        {reserveSpace && <div className={styles.indicatorSpacer} />}
                    </PressButton>
                )
            })}
        </div>
    )
}
