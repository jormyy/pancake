import { useState } from 'react'
import { DaySelector } from '@/components/DaySelector'
import { usePageMetrics } from '@/components/ui/Page'

const days = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((dayLabel, index) => ({
    dayLabel, dateNum: index + 2, date: `2026-11-0${index + 2}`, isToday: false,
    hasGames: index !== 1, playingTeams: index === 1 ? [] : ['LAL', 'BOS'],
}))

export default function Dates() {
    const { compact, padX } = usePageMetrics()
    const [date, select] = useState(days[0].date)
    return <>
        <section aria-label="Matchup" style={{ paddingInline: padX }}>
            <DaySelector days={days} selectedDate={date} onSelect={select} compact={compact} matchup />
        </section>
        <section aria-label="Edit lineup">
            <DaySelector days={days} selectedDate={date} onSelect={select} compact={compact} />
        </section>
    </>
}
