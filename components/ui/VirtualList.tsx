import { forwardRef, Fragment, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentType, type ReactElement, type ReactNode, type TouchEventHandler, type UIEvent, type CSSProperties } from 'react'
import { cx } from '@/lib/cx'
import { onSessionCachesCleared } from '@/lib/session-cache-registry'
import styles from './VirtualList.module.css'

/** Where a vertical scroller is: its scroll offset, visible height and content height, in pixels. */
export type ScrollMetrics = { offset: number; viewportHeight: number; contentHeight: number }

export const scrollMetrics = (node: HTMLElement): ScrollMetrics => ({ offset: node.scrollTop, viewportHeight: node.clientHeight, contentHeight: node.scrollHeight })

export type VirtualListRef = {
    scrollToOffset: (options: { offset: number; animated?: boolean }) => void
    scrollTo: (options: { y: number; animated?: boolean }) => void
}

type Slot = ComponentType | ReactElement | null | undefined

type Props<T> = {
    data: readonly T[]
    renderItem: (info: { item: T; index: number }) => ReactNode
    keyExtractor: (item: T, index: number) => string
    ItemSeparatorComponent?: ComponentType | null
    ListHeaderComponent?: Slot
    ListFooterComponent?: Slot
    ListEmptyComponent?: Slot
    /** Lays rows out in this many equal columns. */
    numColumns?: number
    /** Items that take a whole row of a multi-column list. */
    fullSpan?: (item: T) => boolean
    /** Called once per page when the end comes within `onEndReachedThreshold` viewports. */
    onEndReached?: () => void
    /** Defaults to row count. A retained search can supply its scope and cursor, or null to suspend and rearm paging. */
    endReachedKey?: string | null
    onEndReachedThreshold?: number
    onScroll?: (metrics: ScrollMetrics) => void
    /** The scroller's visible height, whenever it changes. */
    onViewportResize?: (height: number) => void
    /** The content's height, whenever it changes. */
    onContentResize?: (height: number) => void
    /** Names a list with rows of different heights that Back returns to, so the next visit starts with their measured heights. */
    sizesKey?: string
    onTouchStart?: TouchEventHandler<HTMLDivElement>
    onTouchMove?: TouchEventHandler<HTMLDivElement>
    onTouchEnd?: TouchEventHandler<HTMLDivElement>
    onTouchCancel?: TouchEventHandler<HTMLDivElement>
    className?: string
    contentClassName?: string
    style?: CSSProperties
    contentContainerStyle?: CSSProperties
    'data-testid'?: string
}

function renderSlot(slot: Slot) {
    if (!slot) return null
    if (typeof slot === 'function') {
        const Slot = slot
        return <Slot />
    }
    return slot
}

/** The index of the first item in the last row of a multi-column list, where full-span items take a row of their own. */
function lastRowStart<T>(data: readonly T[], columns: number, fullSpan?: (item: T) => boolean) {
    let rowStart = 0
    let column = 0
    data.forEach((item, index) => {
        const span = fullSpan?.(item) ? columns : 1
        if (column > 0 && column + span > columns) column = 0
        if (column === 0) rowStart = index
        column = (column + span) % columns
    })
    return rowStart
}

/** A longer single-column list mounts only the rows near its viewport. */
const WINDOW_MIN_ROWS = 60
const WINDOW_FIRST_ROWS = 30
const ESTIMATED_ROW_HEIGHT = 64

type Range = { start: number; end: number }
/** The mounted rows. `held` is the key of a row kept outside the range. */
type Mounted = Range & { held?: string }

const keptHeights = new Map<string, Map<string, number>>()
onSessionCachesCleared(() => keptHeights.clear())

function heightsOf(sizesKey: string) {
    const heights = keptHeights.get(sizesKey) ?? new Map<string, number>()
    keptHeights.delete(sizesKey)
    keptHeights.set(sizesKey, heights)
    if (keptHeights.size > 10) keptHeights.delete(keptHeights.keys().next().value!)
    return heights
}

/** The rows that reach into `from`..`to`, in pixels from the first row's top. */
function rowsBetween(count: number, height: (index: number) => number, from: number, to: number): Range {
    let start = 0
    let top = 0
    while (start < count - 1 && top + height(start) <= from) top += height(start++)
    let end = start
    while (end < count && (end === start || top < to)) top += height(end++)
    return { start, end }
}

/**
 * A vertical list. A short list renders every row and lets the browser skip the work for rows off screen
 * (`content-visibility`). A long one keeps only the rows around its viewport mounted, between two spacers.
 */
function VirtualListInner<T>({
    data, renderItem, keyExtractor, ItemSeparatorComponent, ListHeaderComponent, ListFooterComponent, ListEmptyComponent, numColumns = 1, fullSpan,
    onEndReached, endReachedKey, onEndReachedThreshold = 0.5, onScroll, onViewportResize, onContentResize, sizesKey,
    onTouchStart, onTouchMove, onTouchEnd, onTouchCancel,
    className, contentClassName, style, contentContainerStyle, 'data-testid': testId,
}: Props<T>, ref: React.ForwardedRef<VirtualListRef>) {
    const scroller = useRef<HTMLDivElement>(null)
    const content = useRef<HTMLDivElement>(null)
    const endReachedFor = useRef<number | string | null>(null)
    const windowed = numColumns === 1 && data.length > WINDOW_MIN_ROWS
    const keys = windowed ? data.map(keyExtractor) : []
    const [range, setRange] = useState<Mounted>({ start: 0, end: WINDOW_FIRST_ROWS })
    const spacer = useRef<HTMLDivElement>(null)
    const heights = useRef<Map<string, number>>(undefined as never)
    heights.current ??= sizesKey === undefined ? new Map() : heightsOf(sizesKey)
    const plainRows = useRef(0)
    // Fixed at the first measurement, so unmeasured rows above the viewport never move it.
    const estimate = useRef(0)
    const rowHeight = (index: number) => heights.current.get(keys[index]) ?? (estimate.current || ESTIMATED_ROW_HEIGHT)
    const start = Math.min(range.start, Math.max(0, data.length - 1))
    // A list that has just grown long keeps the rows it had until they are measured, or the ones in view would move.
    const end = Math.min(Math.max(range.end, start + 1, plainRows.current), data.length)
    const heightOf = (from: number, to: number) => {
        let total = 0
        for (let index = from; index < to; index += 1) total += rowHeight(index)
        return total
    }

    const measure = () => {
        const cells = content.current?.querySelectorAll<HTMLElement>(':scope > [data-row]')
        if (!cells) return
        let total = 0
        let measured = 0
        cells.forEach(cell => {
            let next = cell.nextElementSibling as HTMLElement | null
            while (next && next.dataset.row === undefined && next.dataset.spacer === undefined) next = next.nextElementSibling as HTMLElement | null
            // The distance to the next row or spacer includes the separator and any gap.
            const height = next ? next.offsetTop - cell.offsetTop : 0
            if (height <= 0) return
            heights.current.set(cell.dataset.row!, height)
            total += height
            measured += 1
        })
        if (!estimate.current && measured) estimate.current = total / measured
    }

    const place = () => {
        const node = scroller.current
        const first = spacer.current
        if (!windowed || !node || !first || node.clientHeight === 0) return
        const view = node.clientHeight
        const from = node.scrollTop - (first.getBoundingClientRect().top - node.getBoundingClientRect().top + node.scrollTop)
        const needed = rowsBetween(data.length, rowHeight, from - view / 2, from + view * 1.5)
        const wanted = rowsBetween(data.length, rowHeight, from - view, from + view * 2)
        if (start <= needed.start && end >= needed.end && end - start <= (wanted.end - wanted.start) * 2) {
            if (plainRows.current) setRange({ start, end })
            return
        }
        // Removing the focused row would lose the reader's place and stop the keyboard from scrolling the list.
        const focused = node.contains(document.activeElement) ? document.activeElement!.closest<HTMLElement>('[data-row]')?.dataset.row : undefined
        if (wanted.start !== range.start || wanted.end !== range.end) setRange({ ...wanted, held: focused })
    }
    const placeRef = useRef(place)
    useLayoutEffect(() => {
        placeRef.current = place
        if (!windowed) {
            plainRows.current = data.length
            return
        }
        measure()
        place()
        plainRows.current = 0
    })

    useLayoutEffect(() => {
        if (endReachedKey !== undefined && endReachedKey !== endReachedFor.current) endReachedFor.current = null
    }, [endReachedKey])

    useImperativeHandle(ref, () => {
        const move = (offset: number) => {
            if (!scroller.current) return
            scroller.current.scrollTop = offset
            placeRef.current()
        }
        return { scrollToOffset: ({ offset }) => move(offset), scrollTo: ({ y }) => move(y) }
    }, [])

    const checkEnd = useCallback(() => {
        const node = scroller.current
        const page = endReachedKey === undefined ? data.length : endReachedKey
        // A list with no height is hidden (an inactive panel) and must not page.
        if (!node || !onEndReached || data.length === 0 || node.clientHeight === 0 || page === null || endReachedFor.current === page) return
        const remaining = node.scrollHeight - node.scrollTop - node.clientHeight
        if (remaining > onEndReachedThreshold * node.clientHeight) return
        endReachedFor.current = page
        onEndReached()
    }, [data.length, endReachedKey, onEndReached, onEndReachedThreshold])

    useEffect(() => {
        const node = scroller.current
        const inner = content.current
        if (!node || !inner || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(entries => {
            for (const entry of entries) {
                if (entry.target === node) onViewportResize?.(node.clientHeight)
                else onContentResize?.(inner.offsetHeight)
            }
            placeRef.current()
            checkEnd()
        })
        observer.observe(node)
        observer.observe(inner)
        return () => observer.disconnect()
    }, [checkEnd, onContentResize, onViewportResize])

    useEffect(checkEnd, [checkEnd])

    const handleScroll = (event: UIEvent<HTMLDivElement>) => {
        const node = event.currentTarget
        placeRef.current()
        onScroll?.(scrollMetrics(node))
        checkEnd()
    }

    const Separator = ItemSeparatorComponent
    const separator = (index: number) => Separator && index < data.length - 1 ? <Separator /> : null
    // Cells are exactly a share of the width; the last column takes the rounding remainder so full rows span it all.
    // Columns keep each separator inside its item's cell, and the last row has none.
    const lastRow = numColumns > 1 ? lastRowStart(data, numColumns, fullSpan) : data.length
    const mountedRows = () => {
        const held = range.held === undefined ? -1 : keys.indexOf(range.held)
        const before = held >= 0 && held < start ? [held] : []
        const after = held >= end ? [held] : []
        const shown = [...before, ...data.slice(start, end).map((_, offset) => start + offset), ...after]
        const space = (from: number, to: number) => (
            <div key={`space-${from === 0 ? 'top' : to === data.length ? 'end' : 'held'}`} ref={from === 0 ? spacer : undefined}
                data-spacer="" aria-hidden="true" className={styles.spacer} style={{ height: heightOf(from, to) }} />
        )
        return [space(0, shown[0]), ...shown.flatMap((index, position) => {
            const next = shown[position + 1] ?? data.length
            return [
                <Fragment key={`row-${keys[index]}`}>
                    <div className={styles.cell} data-row={keys[index]}>{renderItem({ item: data[index], index })}</div>
                    {separator(index)}
                </Fragment>,
                next > index + 1 || position === shown.length - 1 ? space(index + 1, next) : null,
            ]
        })]
    }
    const rows = numColumns > 1
        ? <div className={styles.grid} style={{ gridTemplateColumns: `repeat(${numColumns - 1}, calc(100% / ${numColumns})) minmax(0, 1fr)` }}>
            {data.map((item, index) => (
                <div key={keyExtractor(item, index)} className={styles.item} style={fullSpan?.(item) ? { gridColumn: '1 / -1' } : undefined}>
                    {renderItem({ item, index })}
                    {Separator && index < lastRow ? <Separator /> : null}
                </div>
            ))}
        </div>
        : !windowed ? data.map((item, index) => (
            <Fragment key={`row-${keyExtractor(item, index)}`}>
                <div className={styles.item}>{renderItem({ item, index })}</div>
                {separator(index)}
            </Fragment>
        )) : mountedRows()
    return (
        <div ref={scroller} className={cx(styles.scroller, className)} style={style} onScroll={handleScroll} data-testid={testId}
            onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchCancel}>
            <div ref={content} className={cx(styles.content, contentClassName)} style={contentContainerStyle}>
                {renderSlot(ListHeaderComponent)}
                {data.length === 0 ? renderSlot(ListEmptyComponent) : rows}
                {renderSlot(ListFooterComponent)}
            </div>
        </div>
    )
}

export const VirtualList = forwardRef(VirtualListInner) as <T>(props: Props<T> & { ref?: React.Ref<VirtualListRef> }) => ReactElement
