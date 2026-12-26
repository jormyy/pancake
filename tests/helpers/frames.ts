import { act } from '@testing-library/react'
import { vi } from 'vitest'

/** Lets useScreenView's background refresh of a cached view run: two animation frames, then its 100ms timer. */
export async function settleBackground() {
    // A test on fake timers drives the clock itself.
    if (vi.isFakeTimers()) return
    await act(async () => {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 120))))
    })
}
