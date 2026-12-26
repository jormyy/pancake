// @vitest-environment happy-dom
import { createRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PageScrollView } from '@/components/ui/PageScrollView'
import type { VirtualListRef } from '@/components/ui/VirtualList'

afterEach(cleanup)

it('reports scrolls in react-native-web ScrollView shape and scrolls to an offset', () => {
    const onScroll = vi.fn()
    const ref = createRef<VirtualListRef>()
    render(<PageScrollView ref={ref} data-testid="page" onScroll={onScroll}><p>Content</p></PageScrollView>)
    const scroller = screen.getByTestId('page')
    ref.current!.scrollTo({ y: 240, animated: false })
    expect(scroller.scrollTop).toBe(240)
    fireEvent.scroll(scroller)
    expect(onScroll).toHaveBeenCalledWith({ nativeEvent: expect.objectContaining({ contentOffset: { x: 0, y: 240 } }) })
    ref.current!.scrollToOffset({ offset: 12 })
    expect(scroller.scrollTop).toBe(12)
})

it('passes touches through for pull-to-refresh', () => {
    const onTouchStart = vi.fn()
    render(<PageScrollView data-testid="page" onTouchStart={onTouchStart}><p>Content</p></PageScrollView>)
    fireEvent.touchStart(screen.getByTestId('page'), { touches: [{ pageX: 1, pageY: 2 }] })
    expect(onTouchStart).toHaveBeenCalledOnce()
})
