import { useIsFocused } from '@/lib/navigation'
import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { onSessionCachesCleared } from '@/lib/session-cache-registry'

// The parts of a scroll or layout event this reads, which PageScrollView and VirtualList events both carry.
type ScrollEvent = { nativeEvent: { contentOffset: { y: number } } }
type LayoutEvent = { nativeEvent: { layout: { height: number } } }

type ScrollTarget = {
    scrollTo?: (options: { y: number; animated: boolean }) => void
    scrollToOffset?: (options: { offset: number; animated: boolean }) => void
}

const positions = new Map<string, number>()
onSessionCachesCleared(() => positions.clear())

export function useScrollRestoration(key: string, target: RefObject<ScrollTarget | null>) {
    const focused = useIsFocused()
    const pending = useRef<number | null>(positions.get(key) ?? null)
    const viewportHeight = useRef(0)
    const contentHeight = useRef(0)
    const restore = useCallback(() => {
        const offset = pending.current
        if (!focused || offset === null || !target.current || !viewportHeight.current || contentHeight.current < offset + viewportHeight.current) return
        if (target.current.scrollToOffset) target.current.scrollToOffset({ offset, animated: false })
        else target.current.scrollTo?.({ y: offset, animated: false })
        pending.current = null
    }, [focused, target])

    useLayoutEffect(() => {
        pending.current = positions.get(key) ?? null
        restore()
    }, [key, focused, restore])

    const onScroll = useCallback((event: ScrollEvent) => {
        if (!focused || pending.current !== null) return
        positions.delete(key)
        positions.set(key, event.nativeEvent.contentOffset.y)
        if (positions.size > 40) positions.delete(positions.keys().next().value!)
    }, [focused, key])
    const onLayout = useCallback((event: LayoutEvent) => {
        viewportHeight.current = event.nativeEvent.layout.height
        restore()
    }, [restore])
    const onContentSizeChange = useCallback((_width: number, height: number) => {
        contentHeight.current = height
        restore()
    }, [restore])

    return { onScroll, onLayout, onContentSizeChange, scrollEventThrottle: 16 }
}
