import { forwardRef, useEffect, useImperativeHandle, useRef, type ReactNode, type TouchEventHandler } from 'react'
import { domStyle } from '@/lib/dom-style'
import { ScrollArea } from './ScrollArea'
import type { ListLayoutEvent, ListScrollEvent, VirtualListRef } from './VirtualList'

type Props = {
    children?: ReactNode
    className?: string
    contentClassName?: string
    /** A React Native style from a caller that has not converted yet. */
    contentStyle?: Parameters<typeof domStyle>[0]
    testID?: string
    onScroll?: (event: ListScrollEvent) => void
    onLayout?: (event: ListLayoutEvent) => void
    onContentSizeChange?: (width: number, height: number) => void
    onTouchStart?: TouchEventHandler<HTMLDivElement>
    onTouchMove?: TouchEventHandler<HTMLDivElement>
    onTouchEnd?: TouchEventHandler<HTMLDivElement>
    onTouchCancel?: TouchEventHandler<HTMLDivElement>
}

/**
 * A page's vertical scroller that reports scroll, layout and content size the way react-native-web's ScrollView did,
 * so pull-to-refresh and scroll restoration read it like VirtualList.
 */
export const PageScrollView = forwardRef<VirtualListRef, Props>(function PageScrollView({
    children, className, contentClassName, contentStyle, testID, onScroll, onLayout, onContentSizeChange,
    onTouchStart, onTouchMove, onTouchEnd, onTouchCancel,
}, ref) {
    const scroller = useRef<HTMLDivElement>(null)
    useImperativeHandle(ref, () => ({
        scrollToOffset: ({ offset }) => { if (scroller.current) scroller.current.scrollTop = offset },
        scrollTo: ({ y }) => { if (scroller.current) scroller.current.scrollTop = y },
    }), [])

    useEffect(() => {
        const node = scroller.current
        const inner = node?.firstElementChild as HTMLElement | null | undefined
        if (!node || !inner || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(entries => {
            for (const entry of entries) {
                if (entry.target === node) onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: node.clientWidth, height: node.clientHeight } } })
                else onContentSizeChange?.(inner.offsetWidth, inner.offsetHeight)
            }
        })
        observer.observe(node)
        observer.observe(inner)
        return () => observer.disconnect()
    }, [onContentSizeChange, onLayout])

    return (
        <ScrollArea ref={scroller} className={className} contentClassName={contentClassName} contentStyle={contentStyle} testID={testID}
            onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchCancel}
            onScroll={onScroll ? event => {
                const node = event.currentTarget
                onScroll({ nativeEvent: {
                    contentOffset: { x: node.scrollLeft, y: node.scrollTop },
                    layoutMeasurement: { width: node.clientWidth, height: node.clientHeight },
                    contentSize: { width: node.scrollWidth, height: node.scrollHeight },
                } })
            } : undefined}>
            {children}
        </ScrollArea>
    )
})
