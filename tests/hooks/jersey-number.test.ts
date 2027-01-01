// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useJerseyNumber } from '@/hooks/use-jersey-number'
import { clearSessionCaches, setSessionOwner } from '@/lib/session-cache-registry'

const queries = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: { from: () => ({ select: () => ({ in: queries.read }) }) } }))
let screen: RenderResult
function Jersey({ id, nbaId, jersey }: { id?: string; nbaId?: string; jersey?: string | null }) {
    // Each probe writes its value as JSON, so null and missing values read back exactly.
    return React.createElement('output', { 'data-value': JSON.stringify(useJerseyNumber(id, nbaId, jersey) ?? null) })
}
const values = () => [...screen.baseElement.querySelectorAll<HTMLElement>('output')].map(node => JSON.parse(node.getAttribute('data-value')!))
beforeEach(() => {
    setSessionOwner('jersey-test')
    clearSessionCaches()
    queries.read.mockReset().mockImplementation(async (_column: string, ids: string[]) => ({ data: ids.map(id => ({ id, nba_id: id, jersey_number: '15' })), error: null }))
})
afterEach(async () => {
    await act(async () => screen?.unmount())
    clearSessionCaches()
    setSessionOwner(null)
})
it('shows supplied jersey numbers without another read', async () => {
    await act(async () => { screen = render(React.createElement(React.Fragment, null,
        React.createElement(Jersey, { id: 'one', jersey: '3' }),
        React.createElement(Jersey, { id: 'two', jersey: null }),
    )) })
    expect(values()).toEqual(['3', null])
    expect(queries.read).not.toHaveBeenCalled()
})
it('fills missing jersey numbers in deduplicated batches of at most 100 players', async () => {
    await act(async () => {
        screen = render(React.createElement(React.Fragment, null, ...Array.from({ length: 206 }, (_, i) => React.createElement(Jersey, { key: i, id: `player-${i % 205}` }))))
    })
    expect(queries.read.mock.calls.map(call => call[1].length)).toEqual([100, 100, 5])
    expect(values().every(value => value === '15')).toBe(true)
    await act(async () => { screen.rerender(React.createElement(Jersey, { id: 'player-0' })) })
    expect(queries.read).toHaveBeenCalledTimes(3)
})
it('finds a player from the NBA identity when no player ID is supplied', async () => {
    await act(async () => { screen = render(React.createElement(Jersey, { nbaId: '1631234' })) })
    expect(queries.read).toHaveBeenCalledWith('nba_id', ['1631234'])
    expect(values()).toEqual(['15'])
})
it('rejects a response from the previous signed-in account', async () => {
    let finish!: (value: unknown) => void
    queries.read.mockReturnValue(new Promise(resolve => { finish = resolve }))
    await act(async () => { screen = render(React.createElement(Jersey, { id: 'old' })) })
    setSessionOwner('new-account')
    await act(async () => {
        finish({ data: [{ id: 'old', jersey_number: '15' }], error: null })
        screen.rerender(React.createElement(Jersey, { jersey: null }))
    })
    expect(values()).toEqual([null])
})
// PANC-631: React Compiler kept the generation read at mount, so a mounted row kept the former account's value.
it('reads again for a replacement account without a remount', async () => {
    await act(async () => { screen = render(React.createElement(Jersey, { id: 'kept' })) })
    expect(values()).toEqual(['15'])
    queries.read.mockResolvedValue({ data: [{ id: 'kept', jersey_number: '30' }], error: null })
    await act(async () => {
        setSessionOwner('replacement')
        screen.rerender(React.createElement(Jersey, { id: 'kept' }))
    })
    expect(values()).toEqual(['30'])
})
it('keeps unknown numbers absent and retries a failed lookup on remount', async () => {
    queries.read.mockResolvedValueOnce({ data: null, error: new Error('Offline') })
    await act(async () => { screen = render(React.createElement(Jersey, { id: 'retry' })) })
    expect(values()).toEqual([null])
    await act(async () => screen.unmount())
    await act(async () => { screen = render(React.createElement(Jersey, { id: 'retry' })) })
    expect(values()).toEqual(['15'])
})
