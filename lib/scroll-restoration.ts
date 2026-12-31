import { useIsFocused } from '@/lib/navigation'
import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { onSessionCachesCleared } from '@/lib/session-cache-registry'


type ScrollTarget = {
    scrollTo?: (options: { y: number; animated: boolean }) => void
    scrollToOffset?: (options: { offset: number; animated: boolean }) => void
}

const positions = new Map<string, number>()
onSessionCachesCleared(() => positions.clear())

export function useScrollRestoration(key: string, target: RefObject<ScrollTarget | null>, allowPartial = false) {
    const focused = useIsFocused()
    const pending = useRef<number | null>(positions.get(key) ?? null)
    const partial = useRef<number | null>(null)
    const viewportHeight = useRef(0)
    const contentHeight = useRef(0)
    const restore = useCallback(() => {
        const wanted = pending.current
        if (!focused || wanted === null || !target.current || !viewportHeight.current) return
        const maximum = Math.max(0, contentHeight.current - viewportHeight.current)
        if (maximum < wanted && (!allowPartial || !maximum)) return
        // Offscreen rows can keep an intrinsic height until we scroll near them.
        const offset = Math.min(wanted, maximum)
        if (target.current.scrollToOffset) target.current.scrollToOffset({ offset, animated: false })
        else target.current.scrollTo?.({ y: offset, animated: false })
        partial.current = offset < wanted ? offset : null
        if (offset === wanted) pending.current = null
    }, [focused, target, allowPartial])

    useLayoutEffect(() => {
        partial.current = null
        pending.current = positions.get(key) ?? null
        restore()
    }, [key, focused, restore])

    const onScroll = useCallback(({ offset }: { offset: number }) => {
        if (!focused) return
        if (pending.current !== null) {
            if (partial.current === null || Math.abs(offset - partial.current) < 1) return
            pending.current = null
            partial.current = null
        }
        positions.delete(key)
        positions.set(key, offset)
        if (positions.size > 40) positions.delete(positions.keys().next().value!)
    }, [focused, key])
    const onViewportResize = useCallback((height: number) => {
        viewportHeight.current = height
        restore()
    }, [restore])
    const onContentResize = useCallback((height: number) => {
        contentHeight.current = height
        restore()
    }, [restore])

    return { onScroll, onViewportResize, onContentResize, restoring: Boolean(pending.current) }
}
