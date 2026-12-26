import React from 'react'
import { vi } from 'vitest'

const navigation = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn(), canGoBack: () => false }))

vi.mock('@/lib/navigation', () => ({ useRouter: () => navigation, useIsFocused: () => true }))

vi.mock('@/components/ui/MaterialIcons', () => ({ default: 'MaterialIcons' }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: vi.fn() } }))
vi.mock('@/lib/shared/api', () => ({ apiPost: vi.fn() }))

vi.mock('react-native', () => ({
    Platform: { OS: 'ios' },
    NativeModules: { BlobModule: null },
    StyleSheet: { create: (styles: unknown) => styles },
    Image: 'Image',
    Pressable: 'Pressable',
    Text: 'Text',
    TextInput: 'TextInput',
    View: 'View',
    Modal: 'Modal',
    ScrollView: 'ScrollView',
}))
vi.mock('@/components/Motion', () => ({
    MotionPressable: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('Pressable', props, children),
    MotionView: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('View', props, children),
}))
export const renderCounts = { avatar: 0 }
vi.mock('@/components/Avatar', () => ({
    Avatar: (props: Record<string, unknown>) => {
        renderCounts.avatar += 1
        return React.createElement('Avatar', props)
    },
}))
vi.mock('@/components/Badge', () => ({ Badge: 'Badge', InjuryBadge: 'InjuryBadge' }))
// ModalLayer portals into document.body, which the test renderer lacks; render its content in place, as the old Modal mock did.
vi.mock('@/components/ui/ModalLayer', () => ({
    ModalLayer: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('Modal', props, children),
}))
vi.mock('@/components/PosTag', () => ({ PosTag: 'PosTag' }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

export { navigation }
