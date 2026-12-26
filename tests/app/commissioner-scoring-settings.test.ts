// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { textHosts } from '@/tests/helpers/dom-tree'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CommissionerSettingsScreen from '@/components/screens/modals/commissioner-settings'
import { EMPTY_COMMISSIONER_SETTINGS_DRAFT } from '@/lib/commissioner-settings-draft'
import { TextField } from '@/components/ui/TextField'
import { instanceOf, instancesOf } from '@/tests/helpers/component-spy'
vi.mock('@/components/ui/TextField', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/ui/TextField')>()
    const { spyComponent } = await import('@/tests/helpers/component-spy')
    return { ...original, TextField: spyComponent('TextField', original.TextField) }
})

const field = (root: HTMLElement, label: string) => root.findAllByType(TextField).find(node => node.getAttribute('aria-label') === label)!

const mocks = vi.hoisted(() => ({ controller: vi.fn(), updateScoring: vi.fn() }))

vi.mock('@/components/commissioner/FuturePickYearsSetting', () => ({ FuturePickYearsSetting: () => null }))
vi.mock('@/components/settings/NotificationAnnouncementComposer', () => ({ NotificationAnnouncementComposer: () => null }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('@/lib/navigation', () => ({ Stack: { Screen: () => null } }))
vi.mock('@/constants/tokens', () => ({ colors: {}, controlSize: { minTouch: 44 }, spacing: { '5xl': 40 } }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: () => null }))
vi.mock('@/components/ScreenErrorFallback', () => ({ ScreenErrorFallback: () => null }))
vi.mock('@/components/ui/ModalScreen', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ModalScreen: mockHost('ModalScreen') }) })
vi.mock('@/components/ui', () => ({ ErrorBanner: () => null, usePageMetrics: () => ({ padX: 16 }) }))
vi.mock('@/hooks/use-commissioner-settings-controller', () => ({
    useCommissionerSettingsController: mocks.controller,
}))


beforeEach(() => {
    vi.clearAllMocks()
    mocks.controller.mockReturnValue({
        draft: { ...EMPTY_COMMISSIONER_SETTINGS_DRAFT, scoring: { double_double: '1.5', triple_double: '3' } },
        authorityReady: true, hasDraft: true, loadState: 'ready', isCommissioner: true,
        lifecycle: { label: 'League setup', actions: [] }, members: [], lowerPriorityActions: [],
        updateScoring: mocks.updateScoring,
    })
})

describe('commissioner scoring bonus inputs', () => {
    it.each([
        ['Double-double', 'double_double', '1.5', '2.5'],
        ['Triple-double', 'triple_double', '3', '4'],
    ])('shows and edits the %s weight', async (label, key, value, changed) => {
        let renderer!: RenderResult
        await act(async () => { renderer = render(React.createElement(CommissionerSettingsScreen)) })
        try {
            const input = field(renderer.baseElement, `${label} weight`)
            expect((input as HTMLInputElement).value).toBe(value)
            await act(async () => { fireEvent.change(input, { target: { value: changed } }) })
            expect(mocks.updateScoring).toHaveBeenCalledWith(key, changed)
        } finally {
            await act(async () => { renderer.unmount() })
        }
    })
})


it('keeps Taxi Tenure and removes the league eligibility toggle', async () => {
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(CommissionerSettingsScreen)) })
    const text = textHosts(renderer.baseElement).map(node => node.textContent).join(' ')
    expect(text).toContain('Taxi Tenure')
    expect(text).not.toContain('Taxi: rookie or fewer than 65 NBA games')
    await act(async () => renderer.unmount())
})

it('shows the league timezone and explains its clock boundaries', async () => {
    const updateField = vi.fn()
    mocks.controller.mockReturnValue({
        ...mocks.controller(), updateField,
        draft: { ...EMPTY_COMMISSIONER_SETTINGS_DRAFT, timezone: 'America/Chicago' },
    })
    let renderer!: RenderResult
    await act(async () => { renderer = render(React.createElement(CommissionerSettingsScreen)) })
    try {
        const input = field(renderer.baseElement, 'League timezone')
        expect((input as HTMLInputElement).value).toBe('America/Chicago')
        expect(input.props.readOnly).toBeFalsy()
        await act(async () => fireEvent.change(input, { target: { value: 'Asia/Tokyo' } }))
        expect(updateField).toHaveBeenCalledWith('timezone', 'Asia/Tokyo')
        const text = textHosts(renderer.baseElement).map(node => node.textContent).join(' ')
        expect(text).toContain('Waiver runs occur at local midnight. All times and day boundaries follow this timezone.')
    } finally {
        await act(async () => renderer.unmount())
    }
})
