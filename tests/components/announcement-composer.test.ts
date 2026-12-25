import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { isPwaUpdateHeld } from '@/lib/pwa-update-guard'
import { NotificationAnnouncementComposer } from '@/components/settings/NotificationAnnouncementComposer'
import { textHosts } from '../helpers/host-tree'

const publish = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', StyleSheet: { create: (value: unknown) => value } }))
vi.mock('@/components/ui/Input', () => ({ Input: 'Input' }))
vi.mock('@/components/ui/Button', () => ({ Button: 'Button' }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league' }, membershipValidated: true, isCommissioner: true }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'commissioner' } }) }))
vi.mock('@/lib/notification-preferences', () => ({ publishLeagueAnnouncement: publish }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('explains in-app delivery and optional commissioner push after publishing', async () => {
    let screen!: ReactTestRenderer
    try {
        await act(async () => { screen = create(React.createElement(NotificationAnnouncementComposer)) })
        await act(async () => screen.root.findByType('Input' as React.ElementType).props.onChangeText('Draft tonight.'))
        const action = screen.root.findByType('Button' as React.ElementType)
        expect(action.props.accessibilityLabel).toBe('Publish announcement')
        await act(async () => action.props.onPress())
        expect(publish).toHaveBeenCalledWith('league', 'Draft tonight.', expect.any(String))
        const text = textHosts(screen.root).map(node => node.props.children).join(' ')
        expect(text).toContain('Members see this in the app.')
        expect(text).toContain('Only members who turned on Commissioner messages also get a push.')
    } finally { await act(async () => screen.unmount()) }
})

it('holds automatic updates while text is unsent and releases after clearing or leaving', async () => {
    vi.stubGlobal('window', new EventTarget())
    let screen!: ReactTestRenderer
    try {
        await act(async () => { screen = create(React.createElement(NotificationAnnouncementComposer)) })
        expect(isPwaUpdateHeld()).toBe(false)
        await act(async () => screen.root.findByType('Input' as React.ElementType).props.onChangeText('Keep this draft.'))
        expect(isPwaUpdateHeld()).toBe(true)
        await act(async () => screen.root.findByType('Input' as React.ElementType).props.onChangeText(''))
        expect(isPwaUpdateHeld()).toBe(false)
        await act(async () => screen.root.findByType('Input' as React.ElementType).props.onChangeText('Another draft.'))
        expect(isPwaUpdateHeld()).toBe(true)
        await act(async () => screen.unmount())
        expect(isPwaUpdateHeld()).toBe(false)
    } finally {
        await act(async () => screen?.unmount())
        vi.unstubAllGlobals()
    }
})
