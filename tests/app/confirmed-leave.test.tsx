// @vitest-environment happy-dom
// A form sends what was confirmed at once. When the server refuses it after the person has left, they are still told.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ChangePassword from '@/components/screens/modals/change-password'
import CreateLeague from '@/components/screens/modals/create-league'
import JoinLeague from '@/components/screens/modals/join-league'
import { NotificationAnnouncementComposer } from '@/components/settings/NotificationAnnouncementComposer'
import { takeRequestId } from '@/lib/api-client'
import { unanswered } from '@/lib/shared/errors'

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
const FORMS: [string, ComponentType, Record<string, string>, string][] = [
    ['change your password', ChangePassword, PASSWORD, 'Update password'],
    ['join the league', JoinLeague, { 'Invite code': 'CODE', 'Your team name': 'Maple' }, 'Join league'],
    ['create the league', CreateLeague, { 'League name': 'Maple League', 'Your team name': 'Maple' }, 'Create league'],
    ['publish your announcement', NotificationAnnouncementComposer, { 'League announcement': 'Draft tonight.' }, 'Publish announcement'],
]
const fill = (values: Record<string, string>) => {
    for (const [label, value] of Object.entries(values)) fireEvent.change(screen.getByLabelText(label), { target: { value } })
}
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

it.each(FORMS)('says that it could not %s when the answer comes after leaving', async (action, Form, values, button) => {
    const reply = Promise.withResolvers<never>()
    calls.send.mockReturnValue(reply.promise)
    const form = render(<Form />)
    fill(values)
    await press(button)
    expect(calls.send).toHaveBeenCalledOnce()
    form.unmount()
    await act(async () => { reply.reject(new Error('The server refused it.')) })
    expect(calls.alert).toHaveBeenCalledExactlyOnceWith(`Could not ${action}`, 'The server refused it.')
})

it.each(FORMS)('does not %s twice after a double tap, or when the person returns and sends it again', async (_action, Form, values, button) => {
    const reply = Promise.withResolvers<{ inviteCode: string }>()
    calls.send.mockReturnValue(reply.promise)
    const form = render(<Form />)
    fill(values)
    const send = screen.getByRole('button', { name: button })
    await act(async () => { send.click(); send.click() })
    form.unmount()
    render(<Form />)
    fill(values)
    expect(screen.getByRole('button', { name: button }).getAttribute('aria-busy')).toBe('true')
    await press(button)
    await act(async () => { reply.resolve({ inviteCode: 'CODE' }) })
    expect(calls.send).toHaveBeenCalledOnce()
    expect(calls.alert).not.toHaveBeenCalled()
})

// The first try may have made the league although no answer came back. The same request finds it again.
it('asks for the same league again after no answer, and for another one once the names change', async () => {
    const ids: (string | undefined)[] = []
    calls.send.mockImplementation(async () => {
        ids.push(takeRequestId())
        throw unanswered()
    })
    render(<CreateLeague />)
    fill({ 'League name': 'Maple League', 'Your team name': 'Maple' })
    await press('Create league')
    await press('Create league')
    fill({ 'League name': 'Oak League' })
    await press('Create league')
    expect(ids).toEqual([expect.any(String), ids[0], expect.any(String)])
    expect(ids[2]).not.toBe(ids[0])
})
