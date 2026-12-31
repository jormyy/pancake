// @vitest-environment happy-dom
import React from 'react'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { findAllByText, buttonsNamed } from '@/tests/helpers/dom-tree'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NoLeagueState } from '@/components/NoLeagueState'

const state = vi.hoisted(() => ({ membershipStatus: 'loading', online: true, loading: true, refresh: vi.fn(), push: vi.fn() }))
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: state.push }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => state }))
vi.mock('@/components/ui', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button'), LoadingState: mockHost('LoadingState') }) })
vi.mock('@/components/ui/PromptFrame', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ PromptFrame: mockHost('PromptFrame') }) })

let screen: RenderResult
beforeEach(() => {
    vi.clearAllMocks()
    state.membershipStatus = 'loading'
    state.loading = true
    state.online = true
})
afterEach(async () => { await act(async () => screen?.unmount()) })
const mount = async () => { await act(async () => { screen = render(React.createElement(NoLeagueState)) }) }

it.each(['loading', 'available'])('keeps %s league access neutral', async membershipStatus => {
    state.membershipStatus = membershipStatus
    await mount()
    expect(findAllMocks(screen.baseElement, 'LoadingState')).toHaveLength(1)
    expect(findAllMocks(screen.baseElement, 'Button')).toHaveLength(0)
    expect(findAllByText(screen.baseElement, 'League access is unavailable')).toHaveLength(0)
    expect(findAllByText(screen.baseElement, 'Welcome to Pancake')).toHaveLength(0)
})

it('shows a retry only after league access fails', async () => {
    await mount()
    expect(findAllMocks(screen.baseElement, 'Button')).toHaveLength(0)
    state.membershipStatus = 'unavailable'
    state.loading = false
    await act(async () => screen.rerender(React.createElement(NoLeagueState)))
    expect(findAllByText(screen.baseElement, 'League access is unavailable')).toHaveLength(1)
    const button = buttonsNamed(screen.baseElement, 'Retry league access')[0]
    expect((button as HTMLButtonElement).disabled).toBe(false)
    await act(async () => fireEvent.click(button))
    expect(state.refresh).toHaveBeenCalledOnce()
})

it('offers league creation only after a confirmed empty membership read', async () => {
    state.membershipStatus = 'empty'
    state.loading = false
    await mount()
    expect(findAllMocks(screen.baseElement, 'LoadingState')).toHaveLength(0)
    expect(findAllByText(screen.baseElement, 'Welcome to Pancake')).toHaveLength(1)
    expect(screen.getByText(/invite code/i).textContent).toMatch(/\bleague\b/i)
    await act(async () => fireEvent.click(buttonsNamed(screen.baseElement, 'Create a League')[0]))
    expect(state.push).toHaveBeenCalledWith('/(modals)/create-league')
})

it('renders no league prompt after sign-out', async () => {
    state.membershipStatus = 'signed-out'
    state.loading = false
    await mount()
    expect(screen.container.innerHTML).toBe('')
})
