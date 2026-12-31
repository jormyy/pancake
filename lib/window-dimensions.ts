import { useSyncExternalStore } from 'react'

export type WindowDimensions = { width: number; height: number; scale: number; fontScale: number }

// The visual viewport (scaled back out of pinch zoom), falling back to the document
// element, so iOS keyboard changes are seen. The first render matches the prerendered document, which knows no size.
const HYDRATION: WindowDimensions = { width: 0, height: 0, scale: 1, fontScale: 1 }
let current: WindowDimensions | null = null

function measure(): WindowDimensions {
    const viewport = window.visualViewport
    const width = viewport ? Math.round(viewport.width * viewport.scale) : document.documentElement.clientWidth
    const height = viewport ? Math.round(viewport.height * viewport.scale) : document.documentElement.clientHeight
    const scale = window.devicePixelRatio || 1
    if (current && current.width === width && current.height === height && current.scale === scale) return current
    current = { width, height, scale, fontScale: 1 }
    return current
}

// Reading visualViewport during React's post-commit snapshot checks can force layout for the entire lineup.
const listeners = new Set<() => void>()
function resize() {
    const before = current
    if (measure() !== before) listeners.forEach(notify => notify())
}
function subscribe(onChange: () => void) {
    const target: EventTarget = window.visualViewport ?? window
    if (!listeners.size) {
        target.addEventListener('resize', resize)
        measure()
    }
    listeners.add(onChange)
    return () => {
        listeners.delete(onChange)
        if (!listeners.size) target.removeEventListener('resize', resize)
    }
}

const getSnapshot = () => listeners.size && current ? current : measure()
const getServerSnapshot = () => HYDRATION

export function useWindowDimensions(): WindowDimensions {
    return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
