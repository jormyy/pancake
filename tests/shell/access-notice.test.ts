// @vitest-environment happy-dom
import React from 'react'
import { act, render as mount, type RenderResult } from '@testing-library/react'
import { findMock } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LeagueAccessNotice } from '@/components/LeagueAccessNotice'

const state = vi.hoisted(() => ({ memberships: [{}], membershipError: null as string | null, online: true, refresh: vi.fn() }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => state }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ ErrorBanner: mockHost('ErrorBanner') }) })
let screen: RenderResult
const render = async () => { await act(async () => { screen = mount(React.createElement(LeagueAccessNotice)) }) }
beforeEach(() => { state.memberships = [{}]; state.membershipError = null; state.online = true; state.refresh.mockReset() })
afterEach(async () => { await act(async () => screen?.unmount()) })

it('announces offline access without entering document flow', async () => {
    state.online = false
    await render()
    const notice = screen.baseElement.querySelector<HTMLElement>('[role="status"]')!
    expect(notice.getAttribute('aria-live')).toBe('polite')
    // The overlay class fixes the notice above the tab bar, out of document flow.
    expect(String(notice.className).split(' ')).toContain('overlay')
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('Offline · showing saved data')
    state.online = true
    await act(async () => screen.rerender(React.createElement(LeagueAccessNotice)))
    expect(screen.container.innerHTML).toBe('')
})

it('keeps the access error visible and retryable in the same overlay', async () => {
    state.membershipError = 'unavailable'
    await render()
    expect(String(screen.baseElement.querySelector<HTMLElement>('[role="status"]')!.className).split(' ')).toContain('overlay')
    const banner = findMock(screen.baseElement, 'ErrorBanner')
    expect(banner.props.message).toBe('League access could not be checked. Tap to retry.')
    await act(async () => banner.props.onRetry())
    expect(state.refresh).toHaveBeenCalledOnce()
})

it('does not announce league access when there is no membership', async () => {
    state.memberships = []
    state.online = false
    await render()
    expect(screen.container.innerHTML).toBe('')
})
