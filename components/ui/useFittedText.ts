import { useLayoutEffect, useRef } from 'react'

export function useFittedText(label: string, enabled = true, inset = 0) {
    const ref = useRef<HTMLSpanElement>(null)
    useLayoutEffect(() => {
        const node = ref.current
        if (!enabled || !node || typeof document === 'undefined') return
        const original = node.style.fontSize
        let disposed = false, base: number | undefined
        const fit = () => {
            if (disposed) return
            base ??= parseFloat(getComputedStyle(node).fontSize)
            if (!Number.isFinite(base)) return
            node.style.fontSize = original
            const available = Math.max(0, node.clientWidth - inset)
            const required = node.scrollWidth
            if (available > 0 && required > available) node.style.fontSize = `${base * available / required}px`
        }
        // The first resize notification runs after layout but before paint. Measuring sooner forces the whole lineup to lay out.
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
        if (!observer) fit()
        observer?.observe(node)
        if (node.parentElement) observer?.observe(node.parentElement)
        void document.fonts?.ready.then(() => { if (base !== undefined) fit() })
        return () => { disposed = true; observer?.disconnect(); node.style.fontSize = original }
    }, [enabled, label, inset])
    return ref
}
