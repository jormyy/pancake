import { useLayoutEffect, useRef } from 'react'
import { Platform, type Text } from 'react-native'

export function useFittedText(label: string, enabled = true, inset = 0) {
    const ref = useRef<Text>(null)
    useLayoutEffect(() => {
        if (!enabled || Platform.OS !== 'web' || typeof document === 'undefined') return
        const node = ref.current as unknown as HTMLElement | null
        if (!node || typeof node.getBoundingClientRect !== 'function') return
        let disposed = false
        const original = node.style.fontSize
        const base = parseFloat(getComputedStyle(node).fontSize)
        const fit = () => {
            if (disposed || !Number.isFinite(base)) return
            node.style.fontSize = original
            const available = Math.max(0, node.clientWidth - inset)
            if (available <= 0) return
            let current = base
            for (let pass = 0; pass < 4 && node.scrollWidth > node.clientWidth; pass += 1) {
                const next = pass === 0
                    ? current * available / node.scrollWidth
                    : Math.floor(current * available / node.scrollWidth * 10) / 10
                if (!Number.isFinite(next) || next >= current) break
                current = next
                node.style.fontSize = `${current}px`
            }
        }
        fit()
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
        observer?.observe(node)
        if (node.parentElement) observer?.observe(node.parentElement)
        void document.fonts?.ready.then(fit)
        return () => { disposed = true; observer?.disconnect(); node.style.fontSize = original }
    }, [enabled, label, inset])
    return ref
}
