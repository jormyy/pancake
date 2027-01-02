// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'

vi.doMock('@/lib/navigation', () => vi.importActual('@/lib/navigation'))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    current: { id: 'member' }, currentLeague: { id: 'league', status: 'drafting' }, membershipValidated: true,
}) }))
const { default: League } = await import('@/components/screens/tabs/league')
afterEach(cleanup)

// A live draft inserts a panel above the mock room composer. The action must not appear first.
it('reveals New mock room with the live draft, never ahead of the first room response', async () => {
    const lobby = held<unknown>()
    boundary.read.mockReturnValue(lobby.promise)
    await act(async () => { render(<MemoryRouter initialEntries={['/league?tab=draft']}><League /></MemoryRouter>) })
    expect(boundary.read.mock.calls[0][0].params.tab).toBe('mockRooms')
    expect(screen.queryByRole('button', { name: 'New mock room' })).toBeNull()
    await act(async () => lobby.resolve({
        activeDraft: { id: 'rookie', draftType: 'snake', status: 'in_progress', isMock: false }, rooms: [],
    }))
    expect(screen.getByRole('button', { name: 'Join Rookie Draft' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'New mock room' })).toBeTruthy()
})
