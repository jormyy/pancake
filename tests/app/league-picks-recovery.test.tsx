// @vitest-environment happy-dom
import { boundary } from '../helpers/screen-view-boundary'
import { fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { storedDraftYear } from '@/lib/picks'

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: { id: 'member' }, currentLeague: { id: 'league' }, membershipValidated: true,
}) }))
vi.mock('@/components/league/prefetchLeagueViews', () => ({ prefetchLeagueViews: () => undefined }))

it('retries a rejected Picks ledger instead of reporting that no picks exist', async () => {
    vi.doUnmock('@/lib/navigation')
    const { default: League } = await import('@/components/screens/tabs/league')
    const ledger = vi.fn().mockRejectedValueOnce(new Error('Picks unavailable')).mockResolvedValue({ picks: [{
        id: 'pick', seasonYear: storedDraftYear(2027), round: 1, isUsed: false,
        originalOwnerMemberId: 'other', originalTeamName: 'Comets', currentOwnerMemberId: 'member', currentTeamName: 'Owls',
    }] })
    boundary.read.mockImplementation(async scope => scope.params.tab === 'draftBoard' ? ledger() : { lockedAssets: [] })
    const page = render(<MemoryRouter initialEntries={['/league?tab=picks']}><League /></MemoryRouter>)
    try {
        const retry = await page.findByRole('button', { name: /Picks could not load.*retry/i })
        expect(page.queryByText(/No future draft picks/)).toBeNull()
        fireEvent.click(retry)
        expect((await page.findByRole('listitem')).textContent).toContain('Comets')
        expect(ledger).toHaveBeenCalledTimes(2)
        expect(page.queryByRole('button', { name: /retry/i })).toBeNull()
    } finally { page.unmount() }
})
