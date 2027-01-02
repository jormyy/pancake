import { type RefObject, useLayoutEffect } from 'react'

export function useMeasuredHeightVar(bar: RefObject<HTMLDivElement | null>, property: string, visible = true, beforeShrink?: (from: number, to: number) => void) {
    useLayoutEffect(() => {
        if (!visible) return
        const node = bar.current
        const root = typeof document === 'undefined' ? null : document.documentElement
        if (!node || !root?.style || typeof node.offsetHeight !== 'number') return
        let height = 0
        const measure = () => {
            const next = node.offsetHeight
            if (next < height) beforeShrink?.(height, next)
            height = next
            root.style.setProperty(property, `${height}px`)
        }
        measure()
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
        observer?.observe(node)
        return () => {
            observer?.disconnect()
            if (height) beforeShrink?.(height, 0)
            root.style.removeProperty(property)
        }
    }, [bar, property, visible, beforeShrink])
}
