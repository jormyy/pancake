// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { textHosts } from '@/tests/helpers/dom-tree'
import { findMock } from '@/tests/helpers/mock-host'
import { expect, it, vi } from 'vitest'
import { isPwaUpdateHeld } from '@/lib/pwa-update-guard'
import { NotificationAnnouncementComposer } from '@/components/settings/NotificationAnnouncementComposer'

const publish = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/components/ui/Input', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Input: mockHost('Input') }) })
vi.mock('@/components/ui/Button', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ Button: mockHost('Button') }) })
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league' }, membershipValidated: true, isCommissioner: true }) }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'commissioner' } }) }))
vi.mock('@/lib/notification-preferences', () => ({ publishLeagueAnnouncement: publish }))

it('explains in-app delivery and optional commissioner push after publishing', async () => {
    let screen!: RenderResult
    try {
        await act(async () => { screen = render(React.createElement(NotificationAnnouncementComposer)) })
        await act(async () => findMock(screen.baseElement, 'Input').props.onChange('Draft tonight.'))
        const action = findMock(screen.baseElement, 'Button')
        expect(action.props['aria-label']).toBe('Publish announcement')
        await act(async () => action.props.onClick())
        expect(publish).toHaveBeenCalledWith('league', 'Draft tonight.', expect.any(String))
        const text = textHosts(screen.baseElement).map(node => node.textContent).join(' ')
        expect(text).toContain('Members see this in the app.')
        expect(text).toContain('Only members who turned on Commissioner messages also get a push.')
    } finally { await act(async () => screen.unmount()) }
})

it('holds automatic updates while text is unsent and releases after clearing or leaving', async () => {
    vi.stubGlobal('window', new EventTarget())
    let screen!: RenderResult
    try {
        await act(async () => { screen = render(React.createElement(NotificationAnnouncementComposer)) })
        expect(isPwaUpdateHeld()).toBe(false)
        await act(async () => findMock(screen.baseElement, 'Input').props.onChange('Keep this draft.'))
        expect(isPwaUpdateHeld()).toBe(true)
        await act(async () => findMock(screen.baseElement, 'Input').props.onChange(''))
        expect(isPwaUpdateHeld()).toBe(false)
        await act(async () => findMock(screen.baseElement, 'Input').props.onChange('Another draft.'))
        expect(isPwaUpdateHeld()).toBe(true)
        await act(async () => screen.unmount())
        expect(isPwaUpdateHeld()).toBe(false)
    } finally {
        await act(async () => screen?.unmount())
        vi.unstubAllGlobals()
    }
})
