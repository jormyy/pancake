// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { SettingsPanel } from '@/components/league/SettingsPanel'
import { FeedbackProvider } from '@/components/ui/feedback'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/components/league/MyDeadlines', () => ({ MyDeadlines: () => null }))

const clipboard = vi.spyOn(navigator.clipboard, 'writeText')

const copy = () => {
    render(<FeedbackProvider><SettingsPanel inviteCode="MAPLE7" isCommissioner={false} waiverOrder={[]}
        onShareInviteCode={() => {}} onOpenBracket={() => {}} onOpenCommissionerSettings={() => {}} /></FeedbackProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite code' }))
}

// PANC-605: 16 of 16 Copy presses in a browser that refused clipboard access showed nothing.
it('says so when the browser refuses to copy the invite code', async () => {
    clipboard.mockRejectedValue(new DOMException('Write permission denied.', 'NotAllowedError'))
    copy()
    expect(await screen.findByText('Could not share invite')).toBeTruthy()
    expect(screen.queryByText('Copied')).toBeNull()
})

it('confirms a copy that worked', async () => {
    clipboard.mockResolvedValue()
    copy()
    expect(await screen.findByText('Copied')).toBeTruthy()
    expect(clipboard).toHaveBeenLastCalledWith('MAPLE7')
    expect(screen.queryByText('Could not share invite')).toBeNull()
})
