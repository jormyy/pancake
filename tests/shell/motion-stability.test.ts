import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LivePulse } from '@/components/Motion'

const animation = vi.hoisted(() => ({ loop: vi.fn(), spring: vi.fn() }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 402, height: 874 }) }))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: 'MaterialIcons' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let screen: ReactTestRenderer
beforeEach(() => { vi.clearAllMocks() })
afterEach(async () => { await act(async () => screen?.unmount()) })

it('shows live status without starting a repeating animation', async () => {
    await act(async () => { screen = create(React.createElement(LivePulse, { color: 'green' })) })
    expect(animation.loop).not.toHaveBeenCalled()
    expect(screen.root.findAllByType('AnimatedView' as React.ElementType)).toHaveLength(0)
})
