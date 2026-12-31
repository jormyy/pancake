// @vitest-environment happy-dom
import { Activity } from 'react'
import { act, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useComparePlayerData } from '@/components/players/useComparePlayerData'
import { loadComparePlayer } from '@/lib/player-compare'

vi.mock('@/lib/player-compare', () => ({ loadComparePlayer: vi.fn() }))

it('keeps a comparison column through Activity reveal without lending it to a replacement', async () => {
    const data = { games: [], bio: null }
    vi.mocked(loadComparePlayer).mockResolvedValue(data)
    const frames: unknown[] = []
    function Column({ id }: { id: string }) {
        const player = useComparePlayerData(id, 'league', true)
        frames.push(player.data)
        return player.data ? <span>Stats</span> : null
    }
    const view = (id: string, visible = true) => <Activity mode={visible ? 'visible' : 'hidden'}><Column id={id} /></Activity>
    const screen = render(view('a'))
    await act(async () => {})
    const stats = screen.getByText('Stats')
    screen.rerender(view('a', false))
    frames.length = 0
    await act(async () => screen.rerender(view('a')))
    expect(frames.every(frame => frame === data)).toBe(true)
    expect(screen.getByText('Stats')).toBe(stats)
    frames.length = 0
    const next = Promise.withResolvers<typeof data>()
    vi.mocked(loadComparePlayer).mockReturnValueOnce(next.promise)
    screen.rerender(view('b'))
    expect(frames.every(frame => frame === null)).toBe(true)
    await act(async () => next.resolve({ games: [], bio: null }))
    expect(screen.getByText('Stats')).not.toBe(stats)
    screen.unmount()
})
