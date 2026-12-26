// @vitest-environment happy-dom
import React from 'react'
import { findMock } from '@/tests/helpers/mock-host'
import { act, render, fireEvent, type RenderResult } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ClaimsPill } from '@/components/roster/ClaimsPill'

const push = vi.hoisted(() => vi.fn())
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/components/ui/Button', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
let screen: RenderResult

afterEach(async () => { await act(async () => screen?.unmount()); push.mockClear() })
it.each([[0, '/players?section=players'], [1, '/players?section=waivers'], [2, '/players?section=waivers']] as const)('opens the correct section for %s claims', async (count, route) => {
    await act(async () => { screen = render(React.createElement(ClaimsPill, { count })) })
    const button = findMock(screen.baseElement, 'Button')
    expect(button.props.title).toBe(`${count} ${count === 1 ? 'Waiver' : 'Waivers'}`)
    expect(button.props.style.minHeight).toBeGreaterThanOrEqual(44)
    expect(button.props.style.minWidth).toBeGreaterThanOrEqual(44)
    await act(async () => fireEvent.click(button))
    expect(push).toHaveBeenCalledExactlyOnceWith(route)
})
