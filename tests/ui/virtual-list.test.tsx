// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import React, { createRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { VirtualList, type VirtualListRef } from '@/components/ui/VirtualList'

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, StyleSheet: { create: (styles: unknown) => styles } }))
afterEach(cleanup)

const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `r${index}`, label: `Row ${index}` }))
const Separator = () => <hr data-testid="separator" />

function geometry(node: HTMLElement, { scrollTop, scrollHeight, clientHeight }: { scrollTop: number; scrollHeight: number; clientHeight: number }) {
    Object.defineProperty(node, 'scrollHeight', { configurable: true, value: scrollHeight })
    Object.defineProperty(node, 'clientHeight', { configurable: true, value: clientHeight })
    node.scrollTop = scrollTop
}

it('renders header, rows with separators between them, and footer, or the empty slot', () => {
    const { rerender } = render(<VirtualList data={rows(3)} keyExtractor={item => item.id} renderItem={({ item }) => <span>{item.label}</span>}
        ItemSeparatorComponent={Separator} ListHeaderComponent={<span>Header</span>} ListFooterComponent={() => <span>Footer</span>} ListEmptyComponent={<span>Empty</span>} />)
    expect(screen.getAllByText(/^Row \d$/).map(node => node.textContent)).toEqual(['Row 0', 'Row 1', 'Row 2'])
    expect(screen.getAllByTestId('separator')).toHaveLength(2)
    expect(screen.getByText('Header')).toBeTruthy()
    expect(screen.getByText('Footer')).toBeTruthy()
    expect(screen.queryByText('Empty')).toBeNull()
    rerender(<VirtualList data={[]} keyExtractor={(item: { id: string }) => item.id} renderItem={() => null} ListEmptyComponent={<span>Empty</span>} />)
    expect(screen.getByText('Empty')).toBeTruthy()
})

it('reports scrolls in the FlashList event shape and scrolls to an offset from its ref', () => {
    const onScroll = vi.fn()
    const ref = createRef<VirtualListRef>()
    render(<VirtualList ref={ref} testID="list" data={rows(2)} keyExtractor={item => item.id} renderItem={({ item }) => <span>{item.label}</span>} onScroll={onScroll} />)
    const list = screen.getByTestId('list')
    geometry(list, { scrollTop: 120, scrollHeight: 2000, clientHeight: 800 })
    fireEvent.scroll(list)
    expect(onScroll.mock.calls[0][0].nativeEvent).toMatchObject({ contentOffset: { y: 120 }, layoutMeasurement: { height: 800 }, contentSize: { height: 2000 } })
    ref.current!.scrollToOffset({ offset: 40, animated: false })
    expect(list.scrollTop).toBe(40)
})

it('asks for more once per page when the end comes within the threshold', () => {
    const onEndReached = vi.fn()
    const view = (count: number) => <VirtualList testID="list" data={rows(count)} keyExtractor={item => item.id}
        renderItem={({ item }) => <span>{item.label}</span>} onEndReached={onEndReached} onEndReachedThreshold={0.5} />
    const { rerender } = render(view(20))
    const list = screen.getByTestId('list')
    geometry(list, { scrollTop: 0, scrollHeight: 2000, clientHeight: 800 })
    fireEvent.scroll(list)
    expect(onEndReached).not.toHaveBeenCalled()
    geometry(list, { scrollTop: 900, scrollHeight: 2000, clientHeight: 800 })
    fireEvent.scroll(list)
    fireEvent.scroll(list)
    expect(onEndReached).toHaveBeenCalledOnce()
    rerender(view(40))
    geometry(list, { scrollTop: 3300, scrollHeight: 4000, clientHeight: 800 })
    fireEvent.scroll(list)
    expect(onEndReached).toHaveBeenCalledTimes(2)
})

it('passes touches through for pull to refresh', () => {
    const touches: number[] = []
    const onTouchStart = vi.fn((event: React.TouchEvent) => { touches.push(event.nativeEvent.touches[0].pageY) })
    const onTouchEnd = vi.fn()
    render(<VirtualList testID="list" data={rows(1)} keyExtractor={item => item.id} renderItem={({ item }) => <span>{item.label}</span>}
        onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} />)
    const list = screen.getByTestId('list')
    fireEvent.touchStart(list, { touches: [{ pageX: 10, pageY: 20 }] })
    fireEvent.touchEnd(list)
    expect(touches).toEqual([20])
    expect(onTouchEnd).toHaveBeenCalledOnce()
})

it('lays out columns with full-row items and keeps separators inside their cells, none on the last row', () => {
    const items = [{ id: 'head', label: 'Header', wide: true }, ...rows(5).map(row => ({ ...row, wide: false }))]
    render(<VirtualList testID="list" data={items} keyExtractor={item => item.id} renderItem={({ item }) => <span>{item.label}</span>}
        numColumns={3} fullSpan={item => item.wide} ItemSeparatorComponent={Separator} />)
    const grid = screen.getByTestId('list').firstElementChild!.firstElementChild as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('repeat(2, calc(100% / 3)) minmax(0, 1fr)')
    const cells = [...grid.children] as HTMLElement[]
    expect(cells.map(cell => cell.style.gridColumn)).toEqual(['1 / -1', '', '', '', '', ''])
    // FlashList draws no separator under any cell of the last row.
    expect(cells.map(cell => cell.querySelectorAll('[data-testid="separator"]').length)).toEqual([1, 1, 1, 1, 0, 0])
})
