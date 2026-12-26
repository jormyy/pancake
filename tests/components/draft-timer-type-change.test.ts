// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DraftTimerControl } from '@/components/league/DraftChips'
import { TextField } from '@/components/ui/TextField'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/ui/TextField', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/ui/TextField')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, TextField: spyComponent('TextField', original.TextField) }
})

vi.mock('@/lib/draft', () => ({ NOMINATION_ORDER_MODES: [], NOMINATION_ORDER_MODE_LABELS: {}, ROOKIE_TIMER_EXPIRY_BEHAVIORS: [], ROOKIE_TIMER_EXPIRY_BEHAVIOR_LABELS: {} }))

it.each([false, true])('uses the right custom timer unit after switching from rookie=%s', async rookie => {
    const onSelect = vi.fn()
    const props = { selectedValue: 60, onSelect, groupLabel: 'Timer', rookie }
    let screen!: RenderResult
    try {
        await act(async () => { screen = render(React.createElement(DraftTimerControl, props)) })
        await act(async () => screen.rerender(React.createElement(DraftTimerControl, { ...props, rookie: !rookie })))
        const input = instanceOf('TextField')
        expect(input.getAttribute('placeholder')).toBe(rookie ? 'sec' : 'min')
        await act(async () => fireEvent.change(input, { target: { value: '90' } }))
        expect(onSelect).toHaveBeenLastCalledWith(rookie ? 90 : 5400)
    } finally { await act(async () => screen.unmount()) }
})

it('keeps minutes while typing a custom duration after an auction-to-rookie switch', async () => {
    const Probe = ({ rookie }: { rookie: boolean }) => {
        const [value, setValue] = React.useState(60)
        return React.createElement(DraftTimerControl, { selectedValue: value, onSelect: setValue, groupLabel: 'Timer', rookie })
    }
    let screen!: RenderResult
    try {
        await act(async () => { screen = render(React.createElement(Probe, { rookie: false })) })
        await act(async () => screen.rerender(React.createElement(Probe, { rookie: true })))
        await act(async () => fireEvent.change(instanceOf('TextField'), { target: { value: '120' } }))
        expect(instanceOf('TextField').getAttribute('placeholder')).toBe('min')
        expect((instanceOf('TextField') as HTMLInputElement).value).toBe('120')
    } finally { await act(async () => screen.unmount()) }
})
