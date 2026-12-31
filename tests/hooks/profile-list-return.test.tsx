// @vitest-environment happy-dom
import { act, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useTradePlayerReturn } from '@/hooks/use-trade-player-return'
import { VirtualList } from '@/components/ui/VirtualList'

// A player can be opened after scrolling into space once occupied by an offline notice.
it('restores the used part of the Offers end on Back and retires it on scroll up', () => {
    const offers = [{ id: 'trade-11', player: 'Jordan Park' }]
    function Inbox() {
        const back = useTradePlayerReturn('offers:inbox')
        return <VirtualList data={offers} ref={back.restoreList} keyExtractor={offer => offer.id}
            contentContainerStyle={{ paddingBottom: back.extraSpace }}
            renderItem={({ item }) => <button type="button" onClick={() => {
                back.track({ offset: 3006, contentHeight: 3666, viewportHeight: 660 }, 122)
                back.remember({})
            }}>{item.player}</button>} onScroll={({ offset }) => back.track({ offset, contentHeight: 3666, viewportHeight: 660 })} />
    }
    const list = render(<Inbox />)
    act(() => screen.getByRole('button').click())
    list.unmount()
    const returned = render(<Inbox />)
    const scroller = returned.container.firstElementChild as HTMLElement
    const rows = scroller.firstElementChild as HTMLElement
    expect(scroller.scrollTop).toBe(3006)
    expect(rows.style.paddingBottom).toBe('122px')
    act(() => {
        scroller.scrollTop = 0
        scroller.dispatchEvent(new Event('scroll'))
    })
    expect(rows.style.paddingBottom).toBe('0px')
})
