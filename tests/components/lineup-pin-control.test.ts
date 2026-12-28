// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult, fireEvent } from '@testing-library/react'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { expect, it, vi } from 'vitest'
import { LineupPinControl } from '@/components/LineupPinControl'

vi.mock('@/components/Motion', () => ({ PressButton: 'button' }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ visible, title, children }: { visible: boolean; title: string; children: React.ReactNode }) => visible ? React.createElement('section', { 'data-mock': 'Sheet', title }, children) : null }))


it('announces one selected pin and sends the chosen role', async () => {
    const onChange = vi.fn()
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LineupPinControl, { name: 'Player', pin: null, disabled: false, onChange })) })
    try {
        const radios = [...screen.baseElement.querySelectorAll<HTMLElement>('[role="radio"]')]
        expect(radios.map(radio => radio.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false'])
        await act(async () => { fireEvent.click(radios[0]) })
        expect(onChange).toHaveBeenCalledWith('start')
        await act(async () => { screen.rerender(React.createElement(LineupPinControl, { name: 'Player', pin: 'start', disabled: true, onChange })) })
        expect(radios.map(radio => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
        onChange.mockClear()
        await act(async () => { fireEvent.click(radios[2]) })
        expect(onChange).not.toHaveBeenCalled()
    } finally {
        await act(async () => screen.unmount())
    }
})

it('shows the current pin as one compact control and opens every choice in a sheet', async () => {
    const onChange = vi.fn()
    let screen!: RenderResult
    await act(async () => { screen = render(React.createElement(LineupPinControl, { name: 'Player', pin: 'bench', disabled: false, onChange, compact: true })) })
    try {
        expect([...screen.baseElement.querySelectorAll<HTMLElement>('[role="radio"]')]).toHaveLength(0)
        const trigger = screen.baseElement.querySelector<HTMLElement>('[aria-label="Lineup pin for Player: Bench"]')!
        await act(async () => { fireEvent.click(trigger) })
        expect(findMock(screen.baseElement, 'Sheet').getAttribute('title')).toBe('Pin Player')
        const radios = [...screen.baseElement.querySelectorAll<HTMLElement>('[role="radio"]')]
        expect(radios.map(radio => radio.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true'])
        await act(async () => { fireEvent.click(radios[1]) })
        expect(onChange).toHaveBeenCalledExactlyOnceWith(null)
        expect(findAllMocks(screen.baseElement, 'Sheet')).toHaveLength(0)
    } finally {
        await act(async () => screen.unmount())
    }
})
