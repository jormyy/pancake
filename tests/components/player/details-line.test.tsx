// @vitest-environment happy-dom
import { fireEvent, render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { PlayerDetailsLine } from '@/components/player/PlayerDetailsLine'

// A failed team image on Roster Back must not move the adjoining team and position.
it('reserves the logo width through failure and shows the next team only once its image loads', () => {
    const details = (team: string) => <PlayerDetailsLine team={team} positions={['SG']} />
    const view = render(details('ATL'))
    const label = view.getByText('ATL · SG')
    const image = view.getByTestId('team-logo')
    const width = image.style.width
    expect(parseFloat(width)).toBeGreaterThan(0)
    fireEvent.error(image)
    expect(label.previousElementSibling).not.toBeNull()
    expect((label.previousElementSibling as HTMLElement).style.width).toBe(width)
    expect(view.queryByRole('img')).toBeNull()
    view.rerender(details('TOR'))
    const next = view.getByTestId('team-logo')
    expect(view.queryByRole('img')).toBeNull()
    fireEvent.load(next)
    expect(view.getByRole('img', { name: 'TOR' })).toBe(next)
    expect(next.style.width).toBe(width)
})
