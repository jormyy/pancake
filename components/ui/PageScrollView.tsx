import { forwardRef, useEffect, useImperativeHandle, useRef, type ReactNode, type TouchEventHandler, type CSSProperties } from 'react'
import { ScrollArea } from './ScrollArea'
import { scrollMetrics, type ScrollMetrics, type VirtualListRef } from './VirtualList'

type Props = {
    children?: ReactNode
    className?: string
    contentClassName?: string
    contentStyle?: CSSProperties
    'data-testid'?: string
    onScroll?: (metrics: ScrollMetrics) => void
    onViewportResize?: (height: number) => void
    onContentResize?: (height: number) => void
    onTouchStart?: TouchEventHandler<HTMLDivElement>
    onTouchMove?: TouchEventHandler<HTMLDivElement>
    onTouchEnd?: TouchEventHandler<HTMLDivElement>
    onTouchCancel?: TouchEventHandler<HTMLDivElement>
}

/** A page's vertical scroller that reports its scroll metrics and sizes like VirtualList, for pull-to-refresh and scroll restoration. */
export const PageScrollView = forwardRef<VirtualListRef, Props>(function PageScrollView({
    children, className, contentClassName, contentStyle, 'data-testid': testId, onScroll, onViewportResize, onContentResize,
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
                if (entry.target === node) onViewportResize?.(node.clientHeight)
                else onContentResize?.(inner.offsetHeight)
            }
        })
        observer.observe(node)
        observer.observe(inner)
        return () => observer.disconnect()
    }, [onContentResize, onViewportResize])

    return (
        <ScrollArea ref={scroller} className={className} contentClassName={contentClassName} contentStyle={contentStyle} data-testid={testId}
            onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchCancel}
            onScroll={onScroll ? event => onScroll(scrollMetrics(event.currentTarget)) : undefined}>
            {children}
        </ScrollArea>
    )
})
