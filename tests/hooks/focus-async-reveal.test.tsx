// @vitest-environment happy-dom
import { Activity, useEffect, type EffectCallback } from 'react'
import { act, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useFocusAsyncData } from '@/hooks/use-focus-async-data'

vi.mock('@/lib/navigation', () => ({ useFocusEffect: (effect: EffectCallback) => useEffect(effect, [effect]) }))

// React stops effects for a kept tab without discarding its rows. Revealing it must not replay the initial empty state.
it('keeps a ranking row mounted on reveal and ignores a late read from before the tab was hidden', async () => {
    const first = Promise.withResolvers<string>()
    const recheck = Promise.withResolvers<string>()
    const read = vi.fn<() => Promise<string>>().mockResolvedValueOnce('Comets').mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(recheck.promise).mockResolvedValue('Falcons')
    function Ranking({ league }: { league: string }) {
        const { data, refresh } = useFocusAsyncData(read, [league])
        return data ? <button onClick={() => void refresh()}>{data}</button> : null
    }
    const panel = (active: boolean, league = 'summer') => <Activity mode={active ? 'visible' : 'hidden'}><Ranking league={league} /></Activity>
    const view = render(panel(true))
    try {
        const row = await view.findByText('Comets')
        act(() => row.click())
        view.rerender(panel(false))
        view.rerender(panel(true))
        expect(view.queryByText('Comets')).toBe(row)
        await act(async () => first.resolve('Old name'))
        expect(view.queryByText('Comets')).toBe(row)
        await act(async () => recheck.resolve('New name'))
        expect(view.getByText('New name')).toBe(row)
        view.rerender(panel(false))
        view.rerender(panel(true, 'winter'))
        expect(view.queryByText('New name')).toBeNull()
        await view.findByText('Falcons')
    } finally { view.unmount() }
})
