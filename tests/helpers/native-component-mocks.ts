import React from 'react'
import { vi } from 'vitest'

const navigation = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn(), canGoBack: () => false }))

vi.mock('@/lib/navigation', () => ({ useRouter: () => navigation, useIsFocused: () => true }))

vi.mock('@/lib/supabase', () => ({ supabase: { from: vi.fn() } }))
vi.mock('@/lib/shared/api', () => ({ apiPost: vi.fn() }))

vi.mock('@/components/Motion', async () => {
    const { mockHost } = await import('./mock-host')
    return { PressButton: mockHost('PressButton'), MotionView: mockHost('MotionView') }
})
export const renderCounts = { avatar: 0 }
vi.mock('@/components/Avatar', async () => {
    const { mockHost } = await import('./mock-host')
    const Host = mockHost('Avatar')
    return {
        Avatar: (props: Record<string, unknown>) => {
            renderCounts.avatar += 1
            return React.createElement(Host, props)
        },
    }
})
vi.mock('@/components/Badge', async () => {
    const { mockHost } = await import('./mock-host')
    return { Badge: mockHost('Badge'), InjuryBadge: mockHost('InjuryBadge') }
})
// Dialog content renders in place instead of in a body portal, so a test reads it from the screen it rendered.
vi.mock('@/components/ui/ModalLayer', async () => {
    const { mockHost } = await import('./mock-host')
    return { ModalLayer: mockHost('ModalLayer') }
})
vi.mock('@/components/PosTag', async () => {
    const { mockHost } = await import('./mock-host')
    return { PosTag: mockHost('PosTag') }
})

export { navigation }
