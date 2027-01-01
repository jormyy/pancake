import { useCallback, useRef } from 'react'
import { usedScrollSpace } from '@/lib/scroll-space'

export function useScrollAnchor() {
    const scroller = useRef<HTMLElement | null>(null)
    const lead = useRef<HTMLElement | null>(null)
    const stop = useRef<(() => void) | null>(null)
    const connect = useCallback((offset = 0) => {
        stop.current?.()
        stop.current = null
        const scrollNode = scroller.current
        const leadNode = lead.current
        if (!scrollNode || !leadNode || typeof ResizeObserver === 'undefined') return
        scrollNode.style.overflowAnchor = 'none'
        const content = scrollNode.firstElementChild instanceof HTMLElement ? scrollNode.firstElementChild : null
        const basePadding = content ? parseFloat(getComputedStyle(content).paddingBottom) || 0 : 0
        let spacer = 0
        const setSpacer = (next: number) => {
            spacer = Math.max(0, Math.round(next))
            if (content) content.style.paddingBottom = spacer ? `${basePadding + spacer}px` : ''
        }
        // The previous layout can include space the anchor added below a short proposal.
        // Recreate only what the saved position needs, then trim it as the user scrolls up.
        if (offset > 0 && content) {
            setSpacer(offset + scrollNode.clientHeight - content.offsetHeight)
            scrollNode.scrollTop = offset
        }
        const bouncing = () => scrollNode.scrollTop < 0 || scrollNode.scrollTop > scrollNode.scrollHeight - scrollNode.clientHeight
        let height = leadNode.offsetHeight
        let edge = scrollNode.offsetTop
        let anchor: Element | null = null
        let anchorTop = 0
        let pressed: Element | null = null
        // Space held under the lead when it shrinks with nothing left above to scroll away. A margin keeps the lead's own height readable.
        let gap = 0
        const setGap = (next: number) => {
            gap = next
            leadNode.style.marginBottom = gap ? `${gap}px` : ''
        }
        const track = () => {
            if (leadNode.offsetHeight !== height || scrollNode.offsetTop !== edge) return
            if (spacer) setSpacer(usedScrollSpace(scrollNode, spacer))
            // A resize during elastic scrolling must not turn the bounce into an anchor.
            if (bouncing()) {
                anchor = null
                return
            }
            const { top, bottom } = scrollNode.getBoundingClientRect()
            const control = pressed?.getBoundingClientRect()
            // A second quick tap must land on the same control, so what was pressed below the lead outranks what is in view above it.
            anchor = control && control.bottom > top && control.top < bottom ? leadNode.nextElementSibling
                : [...Array.from(leadNode.children), leadNode.nextElementSibling].find(node => node && node.getBoundingClientRect().bottom > top) ?? null
            anchorTop = anchor?.getBoundingClientRect().top ?? 0
        }
        const press = (event: Event) => {
            pressed = event.target instanceof Element && !leadNode.contains(event.target) && event.target !== scrollNode ? event.target : null
            track()
        }
        // Waits for the scroll to end: moving the page during a swipe stops it.
        const release = () => {
            if (!gap || leadNode.offsetHeight !== height || bouncing()) return
            const left = scrollNode.scrollTop - gap
            setGap(Math.max(0, -left))
            scrollNode.scrollTop = Math.max(0, left)
            track()
        }
        // A notice above the scroller pushes everything in it down as surely as a taller lead. A keyboard only shortens it.
        const observer = new ResizeObserver(entries => {
            if (scrollNode.offsetTop === edge && entries.every(entry => entry.target === scrollNode)) return
            height = leadNode.offsetHeight
            edge = scrollNode.offsetTop
            if (anchor?.isConnected && !bouncing()) {
                const below = anchor === leadNode.nextElementSibling
                const position = scrollNode.scrollTop + anchor.getBoundingClientRect().top - anchorTop - (below ? gap : 0)
                setGap(below && pressed?.isConnected ? Math.max(0, -position) : 0)
                const wanted = Math.max(0, position)
                const shortfall = wanted - (scrollNode.scrollHeight - scrollNode.clientHeight)
                if (shortfall > 0) setSpacer(spacer + shortfall)
                scrollNode.scrollTop = wanted
            }
            track()
        })
        track()
        scrollNode.addEventListener('scroll', track, { passive: true })
        scrollNode.addEventListener('scrollend', release)
        scrollNode.addEventListener('pointerdown', press)
        scrollNode.addEventListener('focusin', press)
        observer.observe(leadNode)
        observer.observe(scrollNode)
        stop.current = () => {
            observer.disconnect()
            scrollNode.removeEventListener('scroll', track)
            scrollNode.removeEventListener('scrollend', release)
            scrollNode.removeEventListener('pointerdown', press)
            scrollNode.removeEventListener('focusin', press)
            setSpacer(0)
            setGap(0)
        }
    }, [])
    const scrollRef = useCallback((node: HTMLElement | null) => {
        scroller.current = node
        connect()
    }, [connect])
    const leadRef = useCallback((node: HTMLElement | null) => {
        lead.current = node
        connect()
    }, [connect])
    return { scrollRef, leadRef, scroller, restore: connect }
}
