import { forwardRef, Fragment, useCallback, useEffect, useImperativeHandle, useRef, type ComponentType, type ReactElement, type ReactNode, type TouchEventHandler, type UIEvent } from 'react'
import { cx } from '@/lib/cx'
import { domStyle } from '@/lib/dom-style'
import styles from './VirtualList.module.css'

type NativeStyle = Parameters<typeof domStyle>[0]

/** The event shapes FlashList passed, so scroll restoration and callers read them unchanged. */
export type ListScrollEvent = { nativeEvent: { contentOffset: { x: number; y: number }; layoutMeasurement: { width: number; height: number }; contentSize: { width: number; height: number } } }
export type ListLayoutEvent = { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }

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
    /** Lays rows out in this many equal columns, like FlashList's numColumns. */
    numColumns?: number
    /** Items that take a whole row of a multi-column list, as FlashList's overrideItemLayout span did. */
    fullSpan?: (item: T) => boolean
    /** Called once per data length when the end comes within `onEndReachedThreshold` viewports. */
    onEndReached?: () => void
    onEndReachedThreshold?: number
    onScroll?: (event: ListScrollEvent) => void
    onLayout?: (event: ListLayoutEvent) => void
    onContentSizeChange?: (width: number, height: number) => void
    onTouchStart?: TouchEventHandler<HTMLDivElement>
    onTouchMove?: TouchEventHandler<HTMLDivElement>
    onTouchEnd?: TouchEventHandler<HTMLDivElement>
    onTouchCancel?: TouchEventHandler<HTMLDivElement>
    /** FlashList tuning props with no DOM meaning. */
    scrollEventThrottle?: number
    extraData?: unknown
    className?: string
    contentClassName?: string
    /** React Native styles from callers that have not converted yet. */
    style?: NativeStyle
    contentContainerStyle?: NativeStyle
    testID?: string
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
 * A vertical list in react-native-web's ScrollView box. It renders every row and lets the browser skip the work for
 * rows off screen (`content-visibility`), instead of FlashList's recycling.
 */
function VirtualListInner<T>({
    data, renderItem, keyExtractor, ItemSeparatorComponent, ListHeaderComponent, ListFooterComponent, ListEmptyComponent, numColumns = 1, fullSpan,
    onEndReached, onEndReachedThreshold = 0.5, onScroll, onLayout, onContentSizeChange,
    onTouchStart, onTouchMove, onTouchEnd, onTouchCancel,
    className, contentClassName, style, contentContainerStyle, testID,
}: Props<T>, ref: React.ForwardedRef<VirtualListRef>) {
    const scroller = useRef<HTMLDivElement>(null)
    const content = useRef<HTMLDivElement>(null)
    const endReachedFor = useRef(-1)

    useImperativeHandle(ref, () => ({
        scrollToOffset: ({ offset }) => { if (scroller.current) scroller.current.scrollTop = offset },
        scrollTo: ({ y }) => { if (scroller.current) scroller.current.scrollTop = y },
    }), [])

    const checkEnd = useCallback(() => {
        const node = scroller.current
        // A list with no height is hidden (an inactive panel) and must not page.
        if (!node || !onEndReached || data.length === 0 || node.clientHeight === 0 || endReachedFor.current === data.length) return
        const remaining = node.scrollHeight - node.scrollTop - node.clientHeight
        if (remaining > onEndReachedThreshold * node.clientHeight) return
        endReachedFor.current = data.length
        onEndReached()
    }, [data.length, onEndReached, onEndReachedThreshold])

    useEffect(() => {
        const node = scroller.current
        const inner = content.current
        if (!node || !inner || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(entries => {
            for (const entry of entries) {
                if (entry.target === node) onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: node.clientWidth, height: node.clientHeight } } })
                else onContentSizeChange?.(inner.scrollWidth, inner.offsetHeight)
            }
            checkEnd()
        })
        observer.observe(node)
        observer.observe(inner)
        return () => observer.disconnect()
    }, [checkEnd, onContentSizeChange, onLayout])

    useEffect(checkEnd, [checkEnd])

    const handleScroll = (event: UIEvent<HTMLDivElement>) => {
        const node = event.currentTarget
        onScroll?.({ nativeEvent: {
            contentOffset: { x: node.scrollLeft, y: node.scrollTop },
            layoutMeasurement: { width: node.clientWidth, height: node.clientHeight },
            contentSize: { width: node.scrollWidth, height: node.scrollHeight },
        } })
        checkEnd()
    }

    const Separator = ItemSeparatorComponent
    const separator = (index: number) => Separator && index < data.length - 1 ? <Separator /> : null
    // FlashList's cells are exactly a share of the width; the last column takes the rounding remainder so full rows span it all.
    // Columns keep each separator inside its item's cell, and like FlashList the last row has none.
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
        <div ref={scroller} className={cx(styles.scroller, className)} style={domStyle(style)} onScroll={handleScroll} data-testid={testID}
            onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchCancel}>
            <div ref={content} className={cx(styles.content, contentClassName)} style={domStyle(contentContainerStyle)}>
                {renderSlot(ListHeaderComponent)}
                {data.length === 0 ? renderSlot(ListEmptyComponent) : rows}
                {renderSlot(ListFooterComponent)}
            </div>
        </div>
    )
}

export const VirtualList = forwardRef(VirtualListInner) as <T>(props: Props<T> & { ref?: React.Ref<VirtualListRef> }) => ReactElement
