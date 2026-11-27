import React from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CommissionerSettingsScreen from '@/app/(modals)/commissioner-settings'
import { EMPTY_COMMISSIONER_SETTINGS_DRAFT } from '@/lib/commissioner-settings-draft'

const mocks = vi.hoisted(() => ({ controller: vi.fn(), updateScoring: vi.fn() }))

vi.mock('@/components/commissioner/FuturePickYearsSetting', () => ({ FuturePickYearsSetting: () => null }))
vi.mock('@/components/settings/NotificationAnnouncementComposer', () => ({ NotificationAnnouncementComposer: () => null }))
vi.mock('@/components/league/DraftChips', () => ({ DraftTimerControl: 'DraftTimerControl' }))
vi.mock('react-native', () => ({
    View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
    useWindowDimensions: () => ({ width: 390, height: 844 }),
}))
vi.mock('expo-router', () => ({ Stack: { Screen: () => null } }))
vi.mock('@/constants/tokens', () => ({ colors: {}, controlSize: { minTouch: 44 }, spacing: { '6xl': 40 } }))
vi.mock('@/components/commissioner/settings-styles', () => ({ styles: {} }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: () => null }))
vi.mock('@/components/ScreenErrorFallback', () => ({ ScreenErrorFallback: () => null }))
vi.mock('@/components/ui/ModalScreen', () => ({ ModalScreen: 'ModalScreen' }))
vi.mock('@/components/ui', () => ({ ErrorBanner: () => null, usePageMetrics: () => ({ padX: 16 }) }))
vi.mock('@/hooks/use-commissioner-settings-controller', () => ({
    useCommissionerSettingsController: mocks.controller,
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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
        let renderer!: ReturnType<typeof create>
        await act(async () => { renderer = create(React.createElement(CommissionerSettingsScreen)) })
        try {
            const input = renderer.root.findByProps({ accessibilityLabel: `${label} weight` })
            expect(input.props.value).toBe(value)
            await act(async () => { input.props.onChangeText(changed) })
            expect(mocks.updateScoring).toHaveBeenCalledWith(key, changed)
        } finally {
            await act(async () => { renderer.unmount() })
        }
    })
})


it('keeps Taxi Tenure and removes the league eligibility toggle', async () => {
    let renderer!: ReturnType<typeof create>
    await act(async () => { renderer = create(React.createElement(CommissionerSettingsScreen)) })
    const text = renderer.root.findAllByType('Text' as React.ElementType).map(node => node.props.children).join(' ')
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
    let renderer!: ReturnType<typeof create>
    await act(async () => { renderer = create(React.createElement(CommissionerSettingsScreen)) })
    try {
        const input = renderer.root.findByProps({ accessibilityLabel: 'League timezone' })
        expect(input.props.value).toBe('America/Chicago')
        expect(input.props.editable).toBe(true)
        await act(async () => input.props.onChangeText('Asia/Tokyo'))
        expect(updateField).toHaveBeenCalledWith('timezone', 'Asia/Tokyo')
        const text = renderer.root.findAllByType('Text' as React.ElementType).map(node => node.props.children).join(' ')
        expect(text).toContain('Waiver runs occur at local midnight. All times and day boundaries follow this timezone.')
    } finally {
        await act(async () => renderer.unmount())
    }
})

it('shows the Official League pick timer with Unlimited and shorter choices', async () => {
    const updateField = vi.fn()
    mocks.controller.mockReturnValue({
        ...mocks.controller(), updateField,
        draft: { ...EMPTY_COMMISSIONER_SETTINGS_DRAFT, rookiePickTimer: 1209600 },
    })
    let renderer!: ReturnType<typeof create>
    await act(async () => { renderer = create(React.createElement(CommissionerSettingsScreen)) })
    try {
        const control = renderer.root.findByProps({ groupLabel: 'Pick timer' })
        expect(control.props).toMatchObject({ selectedValue: 1209600, rookie: true, official: true })
        await act(async () => control.props.onSelectUnlimited())
        await act(async () => control.props.onSelect(300))
        expect(updateField.mock.calls).toEqual([['rookiePickTimer', null], ['rookiePickTimer', 300]])
    } finally {
        await act(async () => renderer.unmount())
    }
})

it('shows no pick timer setting outside the Official League', async () => {
    mocks.controller.mockReturnValue({ ...mocks.controller(), draft: { ...EMPTY_COMMISSIONER_SETTINGS_DRAFT } })
    let renderer!: ReturnType<typeof create>
    await act(async () => { renderer = create(React.createElement(CommissionerSettingsScreen)) })
    try {
        expect(renderer.root.findAllByProps({ groupLabel: 'Pick timer' })).toHaveLength(0)
        expect(renderer.root.findAll(node => node.type === 'Text' && node.props.children === 'Rookie draft')).toHaveLength(0)
    } finally {
        await act(async () => renderer.unmount())
    }
})
