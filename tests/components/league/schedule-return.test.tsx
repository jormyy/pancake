// @vitest-environment happy-dom
import { fireEvent, render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { LeagueSchedule } from '@/components/league/LeagueSchedule'
import { TabEntryContext } from '@/contexts/kept-tab'
import { useStandingsVisit } from '@/hooks/use-standings-visit'
import type { LeagueScheduleRow } from '@/lib/cache/view-types'
import schedule from '@/tests/fixtures/league-schedule.json'

const rows = (schedule as LeagueScheduleRow[]).map(row => row.isCurrent ? { ...row, matchupId: 'matchup-5' } : row)

function League({ show, open }: { show: boolean; open: (matchup: string) => void }) {
    const visit = useStandingsVisit('league-member')
    return show ? <LeagueSchedule rows={rows} visit={visit} onOpenMatchup={open} /> : null
}

// Switching sections replaces the address within League. Back from a matchup remounts the same history entry.
it('resumes the selected schedule position after Standings and matchup Back, not on a fresh visit', () => {
    let selected: string | undefined
    const page = (entry: string, show = true) => <TabEntryContext value={entry}><League show={show} open={id => { selected = id }} /></TabEntryContext>
    const league = render(page('schedule'))
    const scroller = () => league.container.firstElementChild as HTMLElement
    scroller().scrollTop = 448
    fireEvent.scroll(scroller())
    league.rerender(page('standings', false))
    league.rerender(page('schedule-again'))
    expect(scroller().scrollTop).toBe(448)
    scroller().scrollTop = 404
    fireEvent.scroll(scroller())
    fireEvent.click(league.getByRole('button', { name: /^Open Week 5,/ }), { detail: 0 })
    expect(selected).toBe('matchup-5')
    league.unmount()
    const back = render(page('schedule-again'))
    expect(back.container.firstElementChild?.scrollTop).toBe(404)
    expect(document.activeElement).toBe(back.getByRole('button', { name: /^Open Week 5,/ }))
    back.unmount()
    const fresh = render(page('new-league-entry'))
    expect(fresh.container.firstElementChild?.scrollTop).toBe(0)
    fresh.unmount()
})
