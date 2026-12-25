import { useCallback, useEffect, useRef, useState } from 'react'
import { webMasks } from '@/constants/tokens'

type Edges = { left: boolean; right: boolean }

const fadeMasks = {
    both: { maskImage: webMasks.fadeBoth, WebkitMaskImage: webMasks.fadeBoth },
    right: { maskImage: webMasks.fadeRight, WebkitMaskImage: webMasks.fadeRight },
    left: { maskImage: webMasks.fadeLeft, WebkitMaskImage: webMasks.fadeLeft },
}

/** Which edges of a horizontal scroller hide content, as a mask style that fades them. */
export function useScrollEdges<T extends HTMLElement = HTMLDivElement>(enabled = true) {
    const trackRef = useRef<T>(null)
    const [edges, setEdges] = useState<Edges>({ left: false, right: false })
    const update = useCallback(() => {
        const track = trackRef.current
        if (!track) return
        const left = track.scrollLeft > 1
        const right = track.scrollWidth - track.scrollLeft - track.clientWidth > 1
        setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
    }, [])
    useEffect(() => {
        const track = trackRef.current
        if (!enabled || !track || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(update)
        observer.observe(track)
        if (track.firstElementChild) observer.observe(track.firstElementChild)
        return () => observer.disconnect()
    }, [enabled, update])
    const fade = edges.left && edges.right ? fadeMasks.both : edges.right ? fadeMasks.right : edges.left ? fadeMasks.left : undefined
    return { trackRef, fade, onScroll: update }
}
