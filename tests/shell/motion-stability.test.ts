// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findAllMocks } from '@/tests/helpers/mock-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LivePulse } from '@/components/Motion'

const animation = vi.hoisted(() => ({ loop: vi.fn(), spring: vi.fn() }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/ui/MaterialIcons', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ default: mockHost('MaterialIcons') }) })
let screen: RenderResult
beforeEach(() => { vi.clearAllMocks() })
afterEach(async () => { await act(async () => screen?.unmount()) })

it('shows live status without starting a repeating animation', async () => {
    await act(async () => { screen = render(React.createElement(LivePulse, { color: 'green' })) })
    expect(animation.loop).not.toHaveBeenCalled()
    expect(findAllMocks(screen.baseElement, 'AnimatedView')).toHaveLength(0)
})
