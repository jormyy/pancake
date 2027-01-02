// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import React, { createRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { VirtualList, type VirtualListRef } from '@/components/ui/VirtualList'

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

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

it('reports scroll metrics and scrolls to an offset from its ref', () => {
    const onScroll = vi.fn()
    const ref = createRef<VirtualListRef>()
    render(<VirtualList ref={ref} data-testid="list" data={rows(2)} keyExtractor={item => item.id} renderItem={({ item }) => <span>{item.label}</span>} onScroll={onScroll} />)
    const list = screen.getByTestId('list')
    geometry(list, { scrollTop: 120, scrollHeight: 2000, clientHeight: 800 })
    fireEvent.scroll(list)
    expect(onScroll.mock.calls[0][0]).toEqual({ offset: 120, viewportHeight: 800, contentHeight: 2000 })
    ref.current!.scrollToOffset({ offset: 40, animated: false })
    expect(list.scrollTop).toBe(40)
})

it('asks for more once per page when the end comes within the threshold', () => {
    const onEndReached = vi.fn()
    const view = (count: number) => <VirtualList data-testid="list" data={rows(count)} keyExtractor={item => item.id}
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

it('deduplicates a retained list by active page even when the visible count stays the same', () => {
    const onEndReached = vi.fn()
    const view = (page: string | null) => <VirtualList data-testid="list" data={rows(20)} keyExtractor={item => item.id}
        renderItem={({ item }) => <span>{item.label}</span>} onEndReached={onEndReached} endReachedKey={page} />
    const { rerender } = render(view('A:20'))
    const list = screen.getByTestId('list')
    geometry(list, { scrollTop: 1200, scrollHeight: 2000, clientHeight: 800 })
    fireEvent.scroll(list)
    rerender(view('A:20'))
    expect(onEndReached).toHaveBeenCalledOnce()
    rerender(view('B:20'))
    fireEvent.scroll(list)
    expect(onEndReached).toHaveBeenCalledTimes(2)
    rerender(view('B:40'))
    expect(onEndReached).toHaveBeenCalledTimes(3)
    rerender(view(null))
    fireEvent.scroll(list)
    expect(onEndReached).toHaveBeenCalledTimes(3)
    rerender(view('B:40'))
    expect(onEndReached).toHaveBeenCalledTimes(4)
    expect(screen.getByTestId('list')).toBe(list)
})

it('passes touches through for pull to refresh', () => {
    const touches: number[] = []
    const onTouchStart = vi.fn((event: React.TouchEvent) => { touches.push(event.touches[0].pageY) })
    const onTouchEnd = vi.fn()
    render(<VirtualList data-testid="list" data={rows(1)} keyExtractor={item => item.id} renderItem={({ item }) => <span>{item.label}</span>}
        onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} />)
    const list = screen.getByTestId('list')
    fireEvent.touchStart(list, { touches: [{ pageX: 10, pageY: 20 }] })
    fireEvent.touchEnd(list)
    expect(touches).toEqual([20])
    expect(onTouchEnd).toHaveBeenCalledOnce()
})

it('lays out columns with full-row items and keeps separators inside their cells, none on the last row', () => {
    const items = [{ id: 'head', label: 'Header', wide: true }, ...rows(5).map(row => ({ ...row, wide: false }))]
    render(<VirtualList data-testid="list" data={items} keyExtractor={item => item.id} renderItem={({ item }) => <span>{item.label}</span>}
        numColumns={3} fullSpan={item => item.wide} ItemSeparatorComponent={Separator} />)
    const grid = screen.getByTestId('list').firstElementChild!.firstElementChild as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe('repeat(2, calc(100% / 3)) minmax(0, 1fr)')
    const cells = [...grid.children] as HTMLElement[]
    expect(cells.map(cell => cell.style.gridColumn)).toEqual(['1 / -1', '', '', '', '', ''])
    // No separator under any cell of the last row.
    expect(cells.map(cell => cell.querySelectorAll('[data-testid="separator"]').length)).toEqual([1, 1, 1, 1, 0, 0])
})

it('mounts only the rows around the viewport of a long list', () => {
    render(<VirtualList data-testid="list" data={rows(600)} keyExtractor={item => item.id} renderItem={({ item }) => <span>{item.label}</span>} />)
    const list = screen.getByTestId('list')
    const mounted = () => screen.getAllByText(/^Row \d+$/).map(node => node.textContent)
    expect(mounted().length).toBeLessThan(40)
    const spacer = list.firstElementChild!.firstElementChild as HTMLElement
    spacer.getBoundingClientRect = () => ({ top: -list.scrollTop }) as DOMRect
    // Unmeasured rows are taken as 64px each.
    geometry(list, { scrollTop: 300 * 64, scrollHeight: 600 * 64, clientHeight: 640 })
    fireEvent.scroll(list)
    expect(mounted()).toContain('Row 300')
    expect(mounted()).not.toContain('Row 0')
    expect(mounted().length).toBeLessThan(60)
    expect(spacer.style.height).toBe(`${290 * 64}px`)
})

it('keeps the focused row of a long list mounted while it scrolls away, and lets it go once focus leaves', () => {
    render(<VirtualList data-testid="list" data={rows(600)} keyExtractor={item => item.id} renderItem={({ item }) => <button>{item.label}</button>} />)
    const list = screen.getByTestId('list')
    const mounted = () => screen.getAllByText(/^Row \d+$/).map(node => node.textContent)
    const spacer = list.firstElementChild!.firstElementChild as HTMLElement
    spacer.getBoundingClientRect = () => ({ top: -list.scrollTop }) as DOMRect
    const scrollTo = (row: number) => {
        geometry(list, { scrollTop: row * 64, scrollHeight: 600 * 64, clientHeight: 640 })
        fireEvent.scroll(list)
    }
    screen.getByText('Row 2').focus()
    for (const row of [300, 500]) {
        scrollTo(row)
        expect(document.activeElement?.textContent).toBe('Row 2')
        expect(mounted()).toContain(`Row ${row}`)
        const spaces = [...list.querySelectorAll<HTMLElement>('[data-spacer]')].reduce((total, node) => total + parseInt(node.style.height), 0)
        expect(spaces).toBe((600 - mounted().length) * 64)
    }
    screen.getByText('Row 2').blur()
    scrollTo(100)
    expect(mounted()).not.toContain('Row 2')
})

/** Gives a list a viewport of 640px and rows whose heights depend on their number. */
function layOut(rowHeight: (row: number) => number) {
    const size = (node: HTMLElement) => node.dataset.spacer === undefined ? rowHeight(Number(node.textContent!.slice(4))) : parseFloat(node.style.height)
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
        let top = 0
        for (let node = this.previousElementSibling; node; node = node.previousElementSibling) top += size(node as HTMLElement)
        return top
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(640)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return { top: this.dataset.spacer === undefined ? 0 : -this.parentElement!.parentElement!.scrollTop } as DOMRect
    })
}
const uneven = (row: number) => row % 5 ? 60 : 200
const topOf = (row: number) => Array.from({ length: row }, (_, index) => uneven(index)).reduce((total, height) => total + height, 0)

it('returns to the same rows of a long list whose rows have different heights', () => {
    layOut(uneven)
    const ref = createRef<VirtualListRef>()
    const view = <VirtualList ref={ref} sizesKey="activity" data-testid="list" data={rows(300)} keyExtractor={item => item.id} renderItem={({ item }) => <span>{item.label}</span>} />
    const first = render(view)
    for (let offset = 0; offset < topOf(250); offset += 500) {
        screen.getByTestId('list').scrollTop = offset
        fireEvent.scroll(screen.getByTestId('list'))
    }
    first.unmount()
    render(view)
    React.act(() => ref.current!.scrollToOffset({ offset: topOf(203) }))
    const before = screen.getByText('Row 203').closest<HTMLElement>('[data-row]')!
    expect(before.offsetTop).toBe(topOf(203))
})

it('keeps the rows in view in place when another page makes a list long', () => {
    layOut(uneven)
    const view = (count: number) => <VirtualList data-testid="list" data={rows(count)} keyExtractor={item => item.id} renderItem={({ item }) => <button>{item.label}</button>} />
    const { rerender } = render(view(50))
    const list = screen.getByTestId('list')
    list.scrollTop = topOf(42)
    fireEvent.scroll(list)
    const row = screen.getByText('Row 42')
    rerender(view(100))
    rerender(view(100))
    expect(screen.getByText('Row 42')).toBe(row)
    expect(row.parentElement!.offsetTop).toBe(topOf(42))
    expect(screen.queryByText('Row 99')).toBeNull()
})
