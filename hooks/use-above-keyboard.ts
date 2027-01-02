import { useLayoutEffect, useRef } from 'react'

/** Lifts a bar at the foot of the screen above the phone's keyboard, which covers the page without resizing it. Nothing else moves. */
export function useAboveKeyboard<T extends HTMLElement>(shown: boolean) {
    const ref = useRef<T>(null)
    useLayoutEffect(() => {
        const bar = ref.current
        const viewport = window.visualViewport
        if (!shown || !bar || !viewport) return
        const fit = () => {
            bar.style.removeProperty('transform')
            const covered = bar.getBoundingClientRect().bottom - viewport.offsetTop - viewport.height
            if (viewport.scale === 1 && covered > 1) bar.style.transform = `translateY(${-covered}px)`
        }
        fit()
        viewport.addEventListener('resize', fit)
        viewport.addEventListener('scroll', fit)
        return () => {
            viewport.removeEventListener('resize', fit)
            viewport.removeEventListener('scroll', fit)
            bar.style.removeProperty('transform')
        }
    }, [shown])
    return ref
}
