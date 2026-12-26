// @vitest-environment happy-dom
import React from 'react'
import { act, render as mount, type RenderResult } from '@testing-library/react'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, expect, it, vi } from 'vitest'
import { DaySelector } from '@/components/DaySelector'
import { getWeekDays } from '@/lib/lineup/read'

const fixture = vi.hoisted(() => ({ dates: [] as string[] }))
vi.mock('@/components/Motion', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PressButton: mockHost('Cell') }) })
vi.mock('@/lib/shared/week', () => ({ getSeasonWeekDates: async () => fixture.dates }))
vi.mock('@/lib/supabase', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ supabase: { from: () => {
    const result = () => ({ data: fixture.dates.map(date => ({ game_date: date, home_team: mockHost('BOS'), away_team: mockHost('NYK') })), error: null })
    const query: object = new Proxy({}, {
        get: (_, key) => key === 'then'
            ? (resolve: (value: ReturnType<typeof result>) => unknown) => resolve(result())
            : () => query,
    })
    return query
} } }) })

let screen: RenderResult
const cell = (label: string) => findAllMocks(screen.baseElement, 'Cell')
    .find(node => node.props['aria-label'].includes(label))!
// Today shows the dot (DaySelector.module.css .dot); a past day with games shows the dash.
const indicator = (label: string, kind: 'dot' | 'dash') => [...cell(label).querySelectorAll<HTMLElement>('div')]
    .some(node => String(node.className).split(' ').includes(kind))
afterEach(async () => { await act(async () => screen?.unmount()); vi.useRealTimers() })

it.each([
    ['2026-10-20T06:59:59Z', '2026-10-20T07:00:01Z', '2026-10-19', '2026-10-20', 'October 19', 'October 20'],
    ['2026-11-02T07:59:59Z', '2026-11-02T08:00:01Z', '2026-11-01', '2026-11-02', 'November 1', 'November 2'],
])('keeps today and past indicators consistent across the league boundary at %s', async (before, after, oldDate, newDate, oldLabel, newLabel) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(before))
    fixture.dates = [oldDate, newDate]
    const days = await getWeekDays(1, 2026)
    const render = (value = days) => React.createElement(DaySelector, { days: value, selectedDate: '2099-01-01', onSelect: () => {} })
    await act(async () => { screen = mount(render()) })
    expect(indicator(oldLabel, 'dot')).toBe(true)
    vi.setSystemTime(new Date(after))
    await act(async () => screen.rerender(render()))
    const withoutResourceReload = { oldToday: indicator(oldLabel, 'dot'), newToday: indicator(newLabel, 'dot') }
    const refreshed = await getWeekDays(1, 2026)
    await act(async () => screen.rerender(render(refreshed)))
    expect(withoutResourceReload).toEqual({ oldToday: false, newToday: true })
    expect(indicator(oldLabel, 'dot')).toBe(false)
    expect(indicator(newLabel, 'dot')).toBe(true)
    expect(indicator(oldLabel, 'dash')).toBe(true)
})
