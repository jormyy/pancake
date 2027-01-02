import { useIsFocused } from '@/lib/navigation'
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { onSessionCachesCleared } from '@/lib/session-cache-registry'


type ScrollTarget = {
    scrollTo?: (options: { y: number; animated: boolean }) => void
    scrollToOffset?: (options: { offset: number; animated: boolean }) => void
}

type ScrollPosition = { offset: number; space: number }
type ScrollSample = { offset: number; contentHeight?: number; viewportHeight?: number; trailingSpace?: number }

const positions = new Map<string, ScrollPosition>()
onSessionCachesCleared(() => positions.clear())

export function useScrollRestoration(key: string, target: RefObject<ScrollTarget | null>, allowPartial = false) {
    const focused = useIsFocused()
    const pending = useRef<number | null>(positions.get(key)?.offset ?? null)
    const [restoredSpace, setRestoredSpace] = useState(() => positions.get(key)?.space ?? 0)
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
        const position = positions.get(key)
        pending.current = position?.offset ?? null
        setRestoredSpace(position?.space ?? 0)
        // The list's ResizeObserver attaches after paint. Enter a restored window before then,
        // leaving the target pending until the measured rows confirm it is reachable.
        if (focused && allowPartial && position && !viewportHeight.current) {
            target.current?.scrollToOffset?.({ offset: position.offset, animated: false })
        }
        restore()
    }, [key, focused, restore, allowPartial, target])

    const onScroll = useCallback(({ offset, contentHeight, viewportHeight, trailingSpace = 0 }: ScrollSample) => {
        if (!focused) return
        let space = 0
        if (allowPartial && contentHeight !== undefined && viewportHeight !== undefined) {
            const maximum = Math.max(0, contentHeight - viewportHeight)
            if (!viewportHeight || offset < 0 || offset > maximum) return
            // A profile visit can outlive the extra room beneath the last row. Carry only
            // the part actually scrolled into, never an elastic overscroll or the full inset.
            const reserved = Math.max(trailingSpace, restoredSpace)
            space = offset > 0 ? Math.max(0, reserved - Math.floor(maximum - offset)) : 0
        }
        if (pending.current !== null) {
            if (partial.current === null || Math.abs(offset - partial.current) < 1) return
            pending.current = null
            partial.current = null
        }
        if (space < restoredSpace) setRestoredSpace(space)
        positions.delete(key)
        positions.set(key, { offset, space })
        if (positions.size > 40) positions.delete(positions.keys().next().value!)
    }, [focused, key, allowPartial, restoredSpace])
    const onViewportResize = useCallback((height: number) => {
        viewportHeight.current = height
        restore()
    }, [restore])
    const onContentResize = useCallback((height: number) => {
        contentHeight.current = height
        restore()
    }, [restore])

    return { onScroll, onViewportResize, onContentResize, restoredSpace, restoring: Boolean(pending.current) }
}
