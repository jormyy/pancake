// @vitest-environment happy-dom
import '../helpers/native-component-mocks'
import React from 'react'
import { act, render as mount, fireEvent, type RenderResult } from '@testing-library/react'
import { findMock } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FuturePickYearsSetting } from '@/components/commissioner/FuturePickYearsSetting'

const state = vi.hoisted(() => ({ years: 5, failure: null as Error | null, update: vi.fn() }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ currentLeague: { id: 'official' } }) }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button'), ErrorBanner: mockHost('ErrorBanner') }) })
vi.mock('@/lib/league', () => ({
    getLeagueFuturePickYears: async () => state.years,
    updateLeagueConfiguration: (...args: unknown[]) => { state.update(...args); return state.failure ? Promise.reject(state.failure) : Promise.resolve() },
}))
let screen: RenderResult
beforeEach(() => { state.years = 5; state.failure = null; state.update.mockClear() })
afterEach(async () => { await act(async () => screen?.unmount()) })
const input = () => screen.baseElement.querySelector('input')!
const button = () => findMock(screen.baseElement, 'Button')
const render = async (disabled = false) => { await act(async () => { screen = mount(React.createElement(FuturePickYearsSetting, { disabled })) }) }

it('loads the official league setting and saves a commissioner change', async () => {
    await render()
    expect(input().value).toBe('5')
    expect(button().props.disabled).toBe(true)
    await act(async () => fireEvent.change(input(), { target: { value: '10' } }))
    await act(async () => button().props.onClick())
    expect(state.update).toHaveBeenCalledWith('official', { future_pick_years: 10 }, null)
    expect(button().props.disabled).toBe(true)
})

it('saves once after a double tap', async () => {
    await render()
    await act(async () => fireEvent.change(input(), { target: { value: '10' } }))
    await act(async () => { const { onClick } = button().props; void onClick(); void onClick() })
    expect(state.update).toHaveBeenCalledOnce()
})

it.each(['0', '11', '1.5', ''])('rejects invalid future years: %s', async value => {
    await render()
    await act(async () => fireEvent.change(input(), { target: { value: value } }))
    await act(async () => button().props.onClick())
    expect(state.update).not.toHaveBeenCalled()
    expect(findMock(screen.baseElement, 'ErrorBanner').props.message).toContain('between 1 and 10')
})

it('shows the server’s traded-pick protection message and preserves the saved value', async () => {
    state.failure = new Error('Future draft years cannot be lower than 5 because a pick in that year has been traded or included in a trade.')
    await render()
    await act(async () => fireEvent.change(input(), { target: { value: '4' } }))
    await act(async () => button().props.onClick())
    expect(findMock(screen.baseElement, 'ErrorBanner').props.message).toBe(state.failure.message)
    expect(button().props.disabled).toBe(false)
})

it('disables changes without commissioner authority', async () => {
    await render(true)
    expect(input().readOnly).toBe(true)
    expect(button().props.disabled).toBe(true)
})
