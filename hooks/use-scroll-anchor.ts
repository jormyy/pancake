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
        let anchor: Element | null = null
        let anchorTop = 0
        const track = () => {
            if (leadNode.offsetHeight !== height) return
            if (spacer) setSpacer(usedScrollSpace(scrollNode, spacer))
            // A resize during elastic scrolling must not turn the bounce into an anchor.
            if (bouncing()) {
                anchor = null
                return
            }
            const top = scrollNode.getBoundingClientRect().top
            anchor = [...Array.from(leadNode.children), leadNode.nextElementSibling].find(node => node && node.getBoundingClientRect().bottom > top) ?? null
            anchorTop = anchor?.getBoundingClientRect().top ?? 0
        }
        const observer = new ResizeObserver(() => {
            height = leadNode.offsetHeight
            if (anchor?.isConnected && !bouncing()) {
                const wanted = Math.max(0, scrollNode.scrollTop + anchor.getBoundingClientRect().top - anchorTop)
                const shortfall = wanted - (scrollNode.scrollHeight - scrollNode.clientHeight)
                if (shortfall > 0) setSpacer(spacer + shortfall)
                scrollNode.scrollTop = wanted
            }
            track()
        })
        track()
        scrollNode.addEventListener('scroll', track, { passive: true })
        observer.observe(leadNode)
        stop.current = () => {
            observer.disconnect()
            scrollNode.removeEventListener('scroll', track)
            setSpacer(0)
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
