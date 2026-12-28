import { forwardRef, Fragment, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, type ComponentType, type ReactElement, type ReactNode, type TouchEventHandler, type UIEvent, type CSSProperties } from 'react'
import { cx } from '@/lib/cx'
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

/**
 * A vertical list. It renders every row and lets the browser skip the work for rows off screen (`content-visibility`).
 */
function VirtualListInner<T>({
    data, renderItem, keyExtractor, ItemSeparatorComponent, ListHeaderComponent, ListFooterComponent, ListEmptyComponent, numColumns = 1, fullSpan,
    onEndReached, endReachedKey, onEndReachedThreshold = 0.5, onScroll, onViewportResize, onContentResize,
    onTouchStart, onTouchMove, onTouchEnd, onTouchCancel,
    className, contentClassName, style, contentContainerStyle, 'data-testid': testId,
}: Props<T>, ref: React.ForwardedRef<VirtualListRef>) {
    const scroller = useRef<HTMLDivElement>(null)
    const content = useRef<HTMLDivElement>(null)
    const endReachedFor = useRef<number | string | null>(null)
    useLayoutEffect(() => {
        if (endReachedKey !== undefined && endReachedKey !== endReachedFor.current) endReachedFor.current = null
    }, [endReachedKey])

    useImperativeHandle(ref, () => ({
        scrollToOffset: ({ offset }) => { if (scroller.current) scroller.current.scrollTop = offset },
        scrollTo: ({ y }) => { if (scroller.current) scroller.current.scrollTop = y },
    }), [])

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
            checkEnd()
        })
        observer.observe(node)
        observer.observe(inner)
        return () => observer.disconnect()
    }, [checkEnd, onContentResize, onViewportResize])

    useEffect(checkEnd, [checkEnd])

    const handleScroll = (event: UIEvent<HTMLDivElement>) => {
        const node = event.currentTarget
        onScroll?.(scrollMetrics(node))
        checkEnd()
    }

    const Separator = ItemSeparatorComponent
    const separator = (index: number) => Separator && index < data.length - 1 ? <Separator /> : null
    // Cells are exactly a share of the width; the last column takes the rounding remainder so full rows span it all.
    // Columns keep each separator inside its item's cell, and the last row has none.
    const lastRow = numColumns > 1 ? lastRowStart(data, numColumns, fullSpan) : data.length
    const rows = numColumns > 1
        ? <div className={styles.grid} style={{ gridTemplateColumns: `repeat(${numColumns - 1}, calc(100% / ${numColumns})) minmax(0, 1fr)` }}>
            {data.map((item, index) => (
                <div key={keyExtractor(item, index)} className={styles.item} style={fullSpan?.(item) ? { gridColumn: '1 / -1' } : undefined}>
                    {renderItem({ item, index })}
                    {Separator && index < lastRow ? <Separator /> : null}
                </div>
            ))}
        </div>
        : data.map((item, index) => (
            <Fragment key={keyExtractor(item, index)}>
                <div className={styles.item}>{renderItem({ item, index })}</div>
                {separator(index)}
            </Fragment>
        ))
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
