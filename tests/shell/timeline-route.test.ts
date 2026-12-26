// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { findAllMocks, findMock } from '@/tests/helpers/mock-host'
import { afterEach, expect, it, vi } from 'vitest'
import TimelineRoute from '@/components/screens/modals/timeline'

const state = vi.hoisted(() => ({ failed: false, loads: 0 }))
vi.mock('@/components/ui/Button', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
vi.mock('@/components/ui/ModalScreen', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ModalScreen: mockHost('ModalScreen') }) })
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/timeline/TimelineScreen', () => ({
    default: () => {
        state.loads += 1
        if (state.failed) throw new Error('Missing screen')
        return React.createElement('TimelineScreen', {}, 'Season events')
    },
}))
let screen: RenderResult
afterEach(async () => { await act(async () => screen?.unmount()); vi.restoreAllMocks() })

it('renders the loaded timeline screen', async () => {
    state.failed = false
    await act(async () => { screen = render(React.createElement(TimelineRoute)) })
    expect(findMock(screen.baseElement, 'TimelineScreen').props.children).toBe('Season events')
    expect(findMock(screen.baseElement, 'ModalScreen').props.title).toBe('Timeline')
})

it('shows a retry after a render failure and recovers on retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    state.failed = true
    state.loads = 0
    await act(async () => { screen = render(React.createElement(TimelineRoute)) })
    expect(screen.baseElement.querySelector<HTMLElement>('[role="alert"]')!.textContent).toContain('could not load')
    expect(findAllMocks(screen.baseElement, 'ModalScreen')).toHaveLength(1)
    const failedLoads = state.loads
    expect(failedLoads).toBeGreaterThan(0)
    state.failed = false
    await act(async () => fireEvent.click(screen.baseElement.querySelector<HTMLElement>('[title="Retry timeline"]')!))
    expect(findMock(screen.baseElement, 'TimelineScreen').props.children).toBe('Season events')
    expect(state.loads).toBeGreaterThan(failedLoads)
})
