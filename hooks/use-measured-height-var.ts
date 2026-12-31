import { type RefObject, useLayoutEffect } from 'react'

export function useMeasuredHeightVar(bar: RefObject<HTMLDivElement | null>, property: string, visible = true) {
    useLayoutEffect(() => {
        if (!visible) return
        const node = bar.current
        const root = typeof document === 'undefined' ? null : document.documentElement
        if (!node || !root?.style || typeof node.offsetHeight !== 'number') return
        const measure = () => root.style.setProperty(property, `${node.offsetHeight}px`)
        measure()
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
        observer?.observe(node)
        return () => {
            observer?.disconnect()
            root.style.removeProperty(property)
        }
    }, [bar, property, visible])
}
