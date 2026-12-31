// @vitest-environment happy-dom
import { Profiler } from 'react'
import { MemoryRouter } from 'react-router'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { searchPayload } from '../helpers/search-view-fixture'

const saved = Array.from({ length: 19 }, (_, index) => `Player${index + 60}`)
vi.doMock('@/lib/navigation', () => vi.importActual('@/lib/navigation'))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/contexts/league-context', () => ({ useLeagueContext: () => ({ memberships: [{}], current: { id: 'member' }, currentLeague: { id: 'league' }, online: true, membershipValidated: true }) }))
vi.mock('@/lib/saved-players', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/saved-players')>(),
    fetchSavedPlayerIds: async () => saved,
    setPlayerSaved: async () => false,
}))
const { default: PlayersScreen } = await import('@/components/screens/tabs/players')
afterEach(cleanup)

it('keeps every other Saved player mounted at the same scroll offset through removal and revalidation', async () => {
    const remaining = saved.filter(id => id !== 'Player71')
    const results = (ids: string[]) => {
        const page = searchPayload(ids)
        for (const player of page.players) player.display_name = player.id
        return page
    }
    const refresh = held<ReturnType<typeof results>>()
    boundary.read.mockResolvedValueOnce(results(saved)).mockReturnValueOnce(refresh.promise)
    const rows = () => screen.queryAllByLabelText(/^Open Player/)
    const frames: { mounted: HTMLElement[]; offset?: number }[] = []
    const record = () => {
        const mounted = rows()
        frames.push({ mounted, offset: mounted[0]?.closest<HTMLElement>('.scroller')?.scrollTop })
    }
    await act(async () => {
        render(<MemoryRouter initialEntries={['/players?section=saved']}>
            <Profiler id="saved" onRender={record}><PlayersScreen /></Profiler>
        </MemoryRouter>)
    })
    const survivors = remaining.map(id => screen.getByLabelText(`Open ${id}`))
    const list = survivors[0].closest<HTMLElement>('.scroller')!
    list.scrollTop = 220
    fireEvent.scroll(list)
    frames.length = 0
    await act(async () => { fireEvent.click(screen.getByLabelText('Remove Player71 from saved list')) })
    expect(boundary.read.mock.calls.at(-1)?.[0].params.includePlayerIds).toEqual(remaining)
    expect(rows()).toHaveLength(remaining.length)
    expect(list.scrollTop).toBe(220)
    expect(screen.getByLabelText('Remove Player70 from saved list').hasAttribute('disabled')).toBe(true)
    await act(async () => refresh.resolve(results(remaining)))
    expect(frames.length).toBeGreaterThan(0)
    for (const { mounted, offset } of frames) {
        expect(offset).toBe(220)
        expect(survivors.every(row => mounted.includes(row))).toBe(true)
    }
    expect(screen.getByLabelText('Remove Player70 from saved list').hasAttribute('disabled')).toBe(false)
    expect(rows()).toHaveLength(remaining.length)
    expect(list.scrollTop).toBe(220)
})
