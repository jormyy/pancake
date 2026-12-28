// @vitest-environment happy-dom
import { boundary, held } from '../helpers/screen-view-boundary'
import { homePayload, lineup } from '../helpers/home-view-fixture'
import { act, fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({
    memberships: [{ id: 'member' }], current: { id: 'member', leagues: { id: 'league' } }, currentLeague: { id: 'league' }, membershipValidated: true,
}) }))

it('selects a Home day without remeasuring the viewport or enabling stale rows before the next lineup arrives', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-27T14:00:00Z'))
    vi.doMock('@/lib/navigation', () => ({ useIsFocused: () => true, useRouter: () => ({}) }))
    const { default: Home } = await import('@/app/(tabs)/index')
    const initial = homePayload('2026-10-27')
    initial.weekDays.push({ ...initial.weekDays[0], date: '2026-10-28', dayLabel: 'W', dateNum: 28, isToday: false })
    initial.myLineup = lineup('Derrick White')
    const next = held<typeof initial>()
    boundary.read.mockResolvedValueOnce(initial).mockReturnValue(next.promise)
    const viewport = Object.assign(new EventTarget(), { height: 844, scale: 1 })
    const width = vi.fn(() => 390)
    vi.stubGlobal('visualViewport', Object.defineProperty(viewport, 'width', { get: width }))
    const screen = render(<Home />)
    try {
        const wednesday = await screen.findByRole('button', { name: /Wednesday, October 28/ })
        expect(width).toHaveBeenCalled()
        width.mockClear()
        fireEvent.click(wednesday)
        expect(wednesday.getAttribute('aria-current')).toBe('date')
        expect(width).not.toHaveBeenCalled()
        expect(screen.getByText('Loading lineup…')).toBeTruthy()
        expect(screen.getByLabelText('Open Derrick White player profile').closest<HTMLElement>('[inert]')?.style.visibility).toBe('hidden')
        await act(async () => next.resolve({ ...initial, selectedDate: '2026-10-28', myLineup: lineup('Jaylen Brown') }))
        expect(screen.getByLabelText('Open Jaylen Brown player profile').closest('[inert]')).toBeNull()
        expect(screen.queryByLabelText('Open Derrick White player profile')).toBeNull()
    } finally { screen.unmount(); vi.doUnmock('@/lib/navigation') }
})
