import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useStartsOverOnReturn } from '@/contexts/kept-tab'
import { cx } from '@/lib/cx'
import styles from './ModalLayer.module.css'

type ModalLayerProps = {
    visible: boolean
    /** 'slide' rises in from the bottom and drops out before it unmounts. */
    animationType?: 'none' | 'slide'
    onRequestClose?: () => void
    children: ReactNode
    'aria-label'?: string
    'aria-labelledby'?: string
}

const focusable = (element: Node) => {
    if (!(element instanceof HTMLElement)) return false
    if (element.hasAttribute('tabindex') && element.tabIndex < 0) return false
    try { element.focus({ preventScroll: true }) } catch { return false }
    return document.activeElement === element
}

function focusFirst(node: Node): boolean {
    for (const child of node.childNodes) if (focusable(child) || focusFirst(child)) return true
    return false
}

function focusLast(node: Node): boolean {
    for (let index = node.childNodes.length - 1; index >= 0; index--) {
        const child = node.childNodes[index]
        if (focusLast(child) || focusable(child)) return true
    }
    return false
}

// Portals are siblings in the document even when the picker lives inside another sheet in React.
const layers: HTMLDivElement[] = []
const SLIDE_MS = 250

export function ModalLayer({ visible, animationType = 'none', onRequestClose, children, ...label }: ModalLayerProps) {
    const [mounted, setMounted] = useState(visible)
    const [closing, setClosing] = useState(false)
    if (visible && (!mounted || closing)) { setMounted(true); setClosing(false) }
    if (!visible && mounted && !closing) {
        if (animationType === 'slide') setClosing(true)
        else setMounted(false)
    }
    useEffect(() => {
        if (!closing) return
        // The timer also ends the slide where animationend never fires, such as a test renderer.
        const timer = setTimeout(() => { setMounted(false); setClosing(false) }, SLIDE_MS)
        return () => clearTimeout(timer)
    }, [closing])
    if (!mounted || typeof document === 'undefined') return null
    const motion = animationType === 'slide' ? closing ? styles.slideOut : styles.slideIn : undefined
    return createPortal(<ActiveLayer onRequestClose={closing ? undefined : onRequestClose} label={label} motion={motion}>{children}</ActiveLayer>, document.body)
}

function ActiveLayer({ onRequestClose, label, motion, children }: { onRequestClose?: () => void; label: Pick<ModalLayerProps, 'aria-label' | 'aria-labelledby'>; motion?: string; children: ReactNode }) {
    const trap = useRef<HTMLDivElement>(null)
    const [opener] = useState(() => document.activeElement)
    const close = useRef(onRequestClose)
    close.current = onRequestClose
    useStartsOverOnReturn()

    useLayoutEffect(() => {
        const root = trap.current!
        const previous = layers.at(-1)
        if (previous) previous.inert = true
        root.inert = false
        layers.push(root)
        const onKeyDown = (event: KeyboardEvent) => {
            if (root.inert || event.key !== 'Escape' || event.repeat || event.defaultPrevented) return
            event.preventDefault()
            event.stopPropagation()
            close.current?.()
        }
        let trapping = false
        let lastFocused: Element | null = null
        const keepFocusInside = () => {
            if (root.inert || trapping) return
            trapping = true
            try {
                if (document.activeElement instanceof Node && !root.contains(document.activeElement)) {
                    let focused = focusFirst(root)
                    if (lastFocused === document.activeElement) focused = focusLast(root)
                    if (!focused) root.focus({ preventScroll: true })
                }
            } finally { trapping = false }
            lastFocused = document.activeElement
        }
        keepFocusInside()
        document.addEventListener('keydown', onKeyDown)
        document.addEventListener('focus', keepFocusInside, true)
        return () => {
            document.removeEventListener('keydown', onKeyDown)
            document.removeEventListener('focus', keepFocusInside, true)
            layers.splice(layers.indexOf(root), 1)
            const top = layers.at(-1)
            if (top) top.inert = false
        }
    }, [])

    useEffect(() => () => {
        if (opener instanceof HTMLElement && document.contains(opener) && (!document.activeElement || document.activeElement === document.body)) opener.focus()
    }, [opener])

    // Focus brackets around the trap, which holds the fixed dialog.
    return (
        <>
            <div className={styles.bracket} tabIndex={0} role="none" />
            <div ref={trap} className={styles.trap}>
                <div className={cx(styles.layer, motion)} role="dialog" aria-modal="true" {...label}>
                    <div className={styles.content}>{children}</div>
                </div>
            </div>
            <div className={styles.bracket} tabIndex={0} role="none" />
        </>
    )
}
