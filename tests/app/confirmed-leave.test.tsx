// @vitest-environment happy-dom
// A form sends what was confirmed at once. When the server refuses it after the person has left, they are still told.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ChangePassword from '@/components/screens/modals/change-password'
import CreateLeague from '@/components/screens/modals/create-league'
import JoinLeague from '@/components/screens/modals/join-league'
import { NotificationAnnouncementComposer } from '@/components/settings/NotificationAnnouncementComposer'

const calls = vi.hoisted(() => ({ send: vi.fn(), alert: vi.fn() }))
vi.mock('@/lib/alert', () => ({ showAlert: calls.alert, showSuccess: vi.fn() }))
vi.mock('@/lib/auth', () => ({ changePassword: calls.send }))
vi.mock('@/lib/league', () => ({ createLeague: calls.send, joinLeague: calls.send }))
vi.mock('@/lib/notification-preferences', () => ({ publishLeagueAnnouncement: calls.send }))
vi.mock('@/lib/navigation', () => ({ useIsFocused: () => true }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({
    useLeagueContext: () => ({ current: { id: 'member' }, currentLeague: { id: 'league' }, membershipValidated: true, isCommissioner: true, refresh: vi.fn() }),
}))
vi.mock('@/components/ui/useGoBack', () => ({ useGoBack: () => vi.fn() }))
vi.mock('@/components/ui/ModalScreen', () => ({ ModalScreen: ({ actions, children }: { actions: React.ReactNode; children: React.ReactNode }) => <>{actions}{children}</> }))

beforeEach(() => { vi.clearAllMocks() })
afterEach(cleanup)

const PASSWORD = { 'Current password': 'old-password', 'New password': 'new-password', 'Confirm new password': 'new-password' }
it.each<[string, ComponentType, Record<string, string>, string]>([
    ['change your password', ChangePassword, PASSWORD, 'Update password'],
    ['join the league', JoinLeague, { 'Invite code': 'CODE', 'Your team name': 'Maple' }, 'Join league'],
    ['create the league', CreateLeague, { 'League name': 'Maple League', 'Your team name': 'Maple' }, 'Create league'],
    ['publish your announcement', NotificationAnnouncementComposer, { 'League announcement': 'Draft tonight.' }, 'Publish announcement'],
])('says that it could not %s when the answer comes after leaving', async (action, Form, values, button) => {
    const reply = Promise.withResolvers<never>()
    calls.send.mockReturnValue(reply.promise)
    const form = render(<Form />)
    for (const [label, value] of Object.entries(values)) fireEvent.change(screen.getByLabelText(label), { target: { value } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: button })) })
    expect(calls.send).toHaveBeenCalledOnce()
    form.unmount()
    await act(async () => { reply.reject(new Error('The server refused it.')) })
    expect(calls.alert).toHaveBeenCalledExactlyOnceWith(`Could not ${action}`, 'The server refused it.')
})
