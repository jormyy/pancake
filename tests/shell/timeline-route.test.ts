import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import TimelineRoute from '@/components/screens/modals/timeline'

const state = vi.hoisted(() => ({ failed: false, loads: 0 }))
vi.mock('react-native', () => ({ Text: 'Text', View: 'View', Platform: { OS: 'web' }, StyleSheet: { create: (value: unknown) => value } }))
vi.mock('@/components/ui/Button', () => ({ Button: 'Button' }))
vi.mock('@/components/ui/ModalScreen', () => ({ ModalScreen: 'ModalScreen' }))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/timeline/TimelineScreen', () => ({
    default: () => {
        state.loads += 1
        if (state.failed) throw new Error('Missing screen')
        return React.createElement('TimelineScreen', {}, 'Season events')
    },
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let screen: ReactTestRenderer
afterEach(async () => { await act(async () => screen?.unmount()); vi.restoreAllMocks() })

it('renders the loaded timeline screen', async () => {
    state.failed = false
    await act(async () => { screen = create(React.createElement(TimelineRoute)) })
    expect(screen.root.findByType('TimelineScreen' as React.ElementType).props.children).toBe('Season events')
    expect(screen.root.findByType('ModalScreen' as React.ElementType).props.title).toBe('Timeline')
})

it('shows a retry after a render failure and recovers on retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    state.failed = true
    state.loads = 0
    await act(async () => { screen = create(React.createElement(TimelineRoute)) })
    expect(screen.root.findByProps({ accessibilityRole: 'alert' }).props.children).toContain('could not load')
    expect(screen.root.findAllByType('ModalScreen' as React.ElementType)).toHaveLength(1)
    const failedLoads = state.loads
    expect(failedLoads).toBeGreaterThan(0)
    state.failed = false
    await act(async () => screen.root.findByProps({ title: 'Retry timeline' }).props.onPress())
    expect(screen.root.findByType('TimelineScreen' as React.ElementType).props.children).toBe('Season events')
    expect(state.loads).toBeGreaterThan(failedLoads)
})
