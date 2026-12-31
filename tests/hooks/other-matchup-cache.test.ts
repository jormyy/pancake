// @vitest-environment happy-dom
import { boundary, bumpView } from '../helpers/screen-view-boundary'
import { homePayload } from '../helpers/home-view-fixture'
import React from 'react'
import { act, render as mount, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useMatchupData } from '@/hooks/use-matchup-data'

let screen: RenderResult | undefined
let latest: ReturnType<typeof useMatchupData>
function Probe({ id, date }: { id?: string; date?: string }) {
    latest = useMatchupData({ id: 'member' }, { id: 'account' }, { id: 'league' }, true, null, undefined, id, date)
    return null
}
async function render(id?: string, date?: string) { await act(async () => { if (screen) screen.rerender(React.createElement(Probe, { id, date })); else screen = mount(React.createElement(Probe, { id, date })) }) }
async function unmount() { await act(async () => screen?.unmount()); screen = undefined }
beforeEach(() => {
    boundary.read.mockImplementation(async scope => {
        const home = homePayload(String(scope.params.date))
        return { ...home, matchup: { ...home.matchup, id: scope.params.matchupId ?? 'own' }, homeTags: { weekDays: 'schedule' } }
    })
})
afterEach(unmount)
it('reads each other matchup once and sends zero view requests on reopen', async () => {
    await render('other-a')
    expect(latest.matchup?.id).toBe('other-a')
    expect(boundary.read).toHaveBeenCalledOnce()
    await unmount(); await render('other-a')
    expect(boundary.read).toHaveBeenCalledOnce()
    await render('other-b')
    expect(latest.matchup?.id).toBe('other-b')
    expect(boundary.read).toHaveBeenCalledTimes(2)
    await render('other-a')
    expect(latest.matchup?.id).toBe('other-a')
    expect(boundary.read).toHaveBeenCalledTimes(2)
    await render()
    expect(latest.matchup?.id).toBe('own')
    expect(boundary.read).toHaveBeenCalledTimes(3)
})
it('keys selected days separately and reuses them on return', async () => {
    await render('other-a')
    const originalDate = latest.selectedDate
    await act(async () => latest.setSelectedDate('2026-11-12'))
    expect(boundary.read).toHaveBeenCalledTimes(2)
    expect(boundary.read.mock.calls[1][0].params).toEqual({ date: '2026-11-12', matchupId: 'other-a', compact: true, homeTags: {} })
    await act(async () => latest.setSelectedDate(originalDate))
    expect(boundary.read).toHaveBeenCalledTimes(2)
})
it('revalidates an opened other matchup after a score change', async () => {
    await render('other-a')
    await act(async () => { await bumpView('league', 'score') })
    expect(boundary.read).toHaveBeenCalledTimes(2)
    expect(boundary.read.mock.calls[1][0].params.homeTags).toEqual({ weekDays: 'schedule' })
})

it('uses the carried date on first open and across matchup changes', async () => {
    await render('other-a', '2026-11-12')
    expect(latest.selectedDate).toBe('2026-11-12')
    expect(boundary.read.mock.calls[0][0].params).toEqual({ date: '2026-11-12', matchupId: 'other-a', compact: true, homeTags: {} })
    await act(async () => latest.setSelectedDate('2026-11-13'))
    await render('other-b', '2026-11-13')
    expect(latest.selectedDate).toBe('2026-11-13')
    expect(boundary.read.mock.calls.at(-1)![0].params).toEqual({ date: '2026-11-13', matchupId: 'other-b', compact: true, homeTags: {} })
    await render('other-a', '2026-11-12')
    expect(latest.selectedDate).toBe('2026-11-12')
})
