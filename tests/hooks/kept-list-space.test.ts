// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useTradePlayerReturn } from '@/hooks/use-trade-player-return'

// Offers and Activity can still be scrolled into the offline notice's space after a profile visit.
it.each([
    { list: 'offers', offset: 3054, contentHeight: 3714, viewportHeight: 660, used: 122 },
    { list: 'activity', offset: 2759, contentHeight: 3417, viewportHeight: 658, used: 194 },
])('keeps only the scrolled end of $list on a second tab return, not the profile sheet', ({ list, offset, contentHeight, viewportHeight, used }) => {
    const open = () => renderHook(({ member, entry }) => useTradePlayerReturn(`${member}:${list}:${entry}`, `${member}:${list}`), {
        initialProps: { member: 'member', entry: 'first' },
    })
    const first = open()
    act(() => {
        first.result.current.track({ offset, contentHeight, viewportHeight }, used)
        first.result.current.remember(list === 'offers' ? { details: true } : {})
    })
    first.unmount()
    const back = open()
    expect(back.result.current.view?.scrollTop).toBe(offset)
    if (list === 'offers') expect(back.result.current.view?.details).toBe(true)
    back.rerender({ member: 'member', entry: 'kept' })
    expect(back.result.current.extraSpace).toBe(used)
    expect(back.result.current.view).toBeUndefined()
    act(() => back.result.current.track({ offset: offset - 40, contentHeight, viewportHeight }))
    expect(back.result.current.extraSpace).toBe(used - 40)
    back.rerender({ member: 'other', entry: 'kept' })
    expect(back.result.current.extraSpace).toBe(0)
    back.rerender({ member: 'member', entry: 'later' })
    expect(back.result.current.extraSpace).toBe(0)
    back.unmount()
})
